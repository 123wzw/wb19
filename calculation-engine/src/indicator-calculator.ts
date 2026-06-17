import { DEFAULT_SERVICE_CONFIG, WARNING_THRESHOLDS, CHANNELS } from 'shared/constants';
import {
  OrderData, TradeData, MarketData, RiskIndicator,
  IndicatorConfig
} from 'shared/types';
import {
  calculateMean, calculateStdDev, calculateZScore, calculateVolatility,
  calculateEWMA, isSameTradingDay, clamp
} from 'shared/utils';
import { RedisClient } from 'shared/redis-client';
import { OrderedTimeWindow, DedupSet } from 'shared/ordered-window';

interface PricePoint {
  timestamp: number;
  id: string;
  price: number;
  source: 'trade' | 'marketdata';
}

interface TradePoint {
  timestamp: number;
  id: string;
  quantity: number;
  price: number;
  side: 'BUY' | 'SELL';
}

interface OrderPoint {
  timestamp: number;
  id: string;
  quantity: number;
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  side: 'BUY' | 'SELL';
}

interface SymbolCalculationState {
  symbol: string;
  priceWindow: OrderedTimeWindow<PricePoint>;
  tradeWindow: OrderedTimeWindow<TradePoint>;
  orderWindow: OrderedTimeWindow<OrderPoint>;
  marketData: MarketData;
  lastUpdateTime: number;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  dayVolume: number;
  dayTurnover: number;
  watermark: number;
}

const indicatorConfig = DEFAULT_SERVICE_CONFIG.indicatorConfig;

const VOLATILITY_WINDOW_MS = 300000;
const TURNOVER_WINDOW_MS = 3600000;
const LIQUIDITY_WINDOW_MS = 60000;
const ORDER_FREQ_WINDOW_MS = 60000;
const MAX_WINDOW_ITEMS = 50000;

const WARNING_LEVEL_ORDER: Record<string, number> = {
  NORMAL: 0,
  CAUTION: 1,
  WARNING: 2,
  ALERT: 3,
};

function maxWarningLevel(
  a: 'NORMAL' | 'CAUTION' | 'WARNING' | 'ALERT',
  b: 'NORMAL' | 'CAUTION' | 'WARNING' | 'ALERT'
): 'NORMAL' | 'CAUTION' | 'WARNING' | 'ALERT' {
  return WARNING_LEVEL_ORDER[a] >= WARNING_LEVEL_ORDER[b] ? a : b;
}

export class IndicatorCalculator {
  private symbolStates: Map<string, SymbolCalculationState> = new Map();
  private indicatorConfig: IndicatorConfig;
  private historicalVolatility: Map<string, number[]> = new Map();
  private historicalTurnover: Map<string, number[]> = new Map();
  private dedupSet: DedupSet;

  constructor(customConfig?: IndicatorConfig) {
    this.indicatorConfig = customConfig || indicatorConfig;
    this.dedupSet = new DedupSet(100000, 300000);
  }

  public updateStateWithOrder(order: OrderData): boolean {
    if (this.dedupSet.has(`order:${order.orderId}`)) {
      return false;
    }
    this.dedupSet.add(`order:${order.orderId}`, order.timestamp);

    const state = this.getOrCreateState(order.symbol);
    
    const orderPoint: OrderPoint = {
      timestamp: order.timestamp,
      id: order.orderId,
      quantity: order.quantity,
      orderType: order.orderType,
      side: order.side,
    };

    const added = state.orderWindow.add(orderPoint);
    if (added) {
      state.lastUpdateTime = Math.max(state.lastUpdateTime, order.timestamp);
      state.watermark = Math.max(state.watermark, order.timestamp);
    }

    return added;
  }

  public updateStateWithTrade(trade: TradeData): boolean {
    if (this.dedupSet.has(`trade:${trade.tradeId}`)) {
      return false;
    }
    this.dedupSet.add(`trade:${trade.tradeId}`, trade.timestamp);

    const state = this.getOrCreateState(trade.symbol);
    
    const tradePoint: TradePoint = {
      timestamp: trade.timestamp,
      id: trade.tradeId,
      quantity: trade.quantity,
      price: trade.price,
      side: trade.side,
    };

    const pricePoint: PricePoint = {
      timestamp: trade.timestamp,
      id: `p_${trade.tradeId}`,
      price: trade.price,
      source: 'trade',
    };

    const tradeAdded = state.tradeWindow.add(tradePoint);
    const priceAdded = state.priceWindow.add(pricePoint);

    if (tradeAdded) {
      if (isSameTradingDay(trade.timestamp, state.lastUpdateTime)) {
        state.dayVolume += trade.quantity;
        state.dayTurnover += trade.price * trade.quantity;
      } else {
        state.dayVolume = trade.quantity;
        state.dayTurnover = trade.price * trade.quantity;
        state.openPrice = trade.price;
        state.highPrice = trade.price;
        state.lowPrice = trade.price;
      }

      if (trade.price > state.highPrice) state.highPrice = trade.price;
      if (trade.price < state.lowPrice) state.lowPrice = trade.price;

      state.lastUpdateTime = Math.max(state.lastUpdateTime, trade.timestamp);
      state.watermark = Math.max(state.watermark, trade.timestamp);
    }

    return tradeAdded || priceAdded;
  }

  public updateStateWithMarketData(md: MarketData): boolean {
    if (this.dedupSet.has(`md:${md.symbol}:${md.timestamp}`)) {
      return false;
    }
    this.dedupSet.add(`md:${md.symbol}:${md.timestamp}`, md.timestamp);

    const state = this.getOrCreateState(md.symbol);
    
    if (state.marketData && md.timestamp < state.marketData.timestamp) {
      state.marketData = md;
      return true;
    }
    state.marketData = md;

    const pricePoint: PricePoint = {
      timestamp: md.timestamp,
      id: `p_md_${md.symbol}_${md.timestamp}`,
      price: md.lastPrice,
      source: 'marketdata',
    };

    const priceAdded = state.priceWindow.add(pricePoint);

    if (state.priceWindow.size() <= 1) {
      state.openPrice = md.lastPrice;
      state.highPrice = md.high24h;
      state.lowPrice = md.low24h;
    }

    state.lastUpdateTime = Math.max(state.lastUpdateTime, md.timestamp);
    state.watermark = Math.max(state.watermark, md.timestamp);

    return priceAdded;
  }

  public calculateIndicators(symbol: string, timestamp: number): RiskIndicator {
    const state = this.getOrCreateState(symbol);
    const warningMessages: string[] = [];

    const volatilityResult = this.calculateIntradayVolatility(state, timestamp);
    const turnoverResult = this.calculateTurnoverAnomaly(state, symbol, timestamp);
    const liquidityResult = this.calculateLiquidityConsumption(state, symbol, timestamp);
    const orderBookImbalance = this.calculateOrderBookImbalance(state);
    const tradeFlowRatio = this.calculateTradeFlowRatio(state, timestamp);
    const orderFrequency = this.calculateOrderFrequency(state, timestamp);
    const largeOrderRatio = this.calculateLargeOrderRatio(state, timestamp);

    const volatilityZScore = this.calculateVolatilityZScore(symbol, volatilityResult.volatility);

    const currentVolHistory = this.historicalVolatility.get(symbol) || [];
    currentVolHistory.push(volatilityResult.volatility);
    if (currentVolHistory.length > 100) {
      currentVolHistory.shift();
    }
    this.historicalVolatility.set(symbol, currentVolHistory);

    const warningLevel = this.determineWarningLevel(
      volatilityZScore,
      turnoverResult.anomalyScore,
      liquidityResult.coefficient,
      warningMessages
    );

    return {
      symbol,
      timestamp,
      calculationTime: Date.now(),
      intradayVolatility: volatilityResult.volatility,
      intradayVolatilityPercent: volatilityResult.volatilityPercent,
      volatilityZScore,
      turnoverRate: turnoverResult.rate,
      turnoverAnomalyScore: turnoverResult.anomalyScore,
      turnoverIsAnomaly: turnoverResult.isAnomaly,
      liquidityConsumptionCoefficient: liquidityResult.coefficient,
      liquidityStressLevel: liquidityResult.stressLevel,
      orderBookImbalance,
      tradeFlowRatio,
      orderFrequency,
      largeOrderRatio,
      warningLevel,
      warningMessages,
    };
  }

  private getOrCreateState(symbol: string): SymbolCalculationState {
    let state = this.symbolStates.get(symbol);
    if (!state) {
      state = {
        symbol,
        priceWindow: new OrderedTimeWindow<PricePoint>(VOLATILITY_WINDOW_MS * 4, MAX_WINDOW_ITEMS),
        tradeWindow: new OrderedTimeWindow<TradePoint>(TURNOVER_WINDOW_MS * 2, MAX_WINDOW_ITEMS),
        orderWindow: new OrderedTimeWindow<OrderPoint>(ORDER_FREQ_WINDOW_MS * 5, MAX_WINDOW_ITEMS),
        marketData: {
          symbol,
          lastPrice: 0,
          bidPrice: 0,
          askPrice: 0,
          bidSize: 0,
          askSize: 0,
          high24h: 0,
          low24h: 0,
          volume24h: 0,
          timestamp: Date.now(),
        },
        lastUpdateTime: Date.now(),
        openPrice: 0,
        highPrice: 0,
        lowPrice: 0,
        dayVolume: 0,
        dayTurnover: 0,
        watermark: 0,
      };
      this.symbolStates.set(symbol, state);
    }
    return state;
  }

  private calculateIntradayVolatility(
    state: SymbolCalculationState,
    timestamp: number
  ): { volatility: number; volatilityPercent: number } {
    const pricePoints = state.priceWindow.getWindow(timestamp);
    
    if (pricePoints.length < 5) {
      return { volatility: 0, volatilityPercent: 0 };
    }

    const pricesInWindow = pricePoints.map(p => p.price);
    const volatility = calculateVolatility(pricesInWindow, pricesInWindow.length);
    const volatilityPercent = volatility * 100;

    return { volatility, volatilityPercent };
  }

  private calculateVolatilityZScore(symbol: string, currentVolatility: number): number {
    const history = this.historicalVolatility.get(symbol) || [];
    if (history.length < 20) return 0;
    
    const mean = calculateMean(history);
    const stdDev = calculateStdDev(history, mean);
    return calculateZScore(currentVolatility, mean, stdDev);
  }

  private calculateTurnoverAnomaly(
    state: SymbolCalculationState,
    symbol: string,
    timestamp: number
  ): { rate: number; anomalyScore: number; isAnomaly: boolean } {
    const trades = state.tradeWindow.getWindow(timestamp);
    
    if (trades.length === 0) {
      return { rate: 0, anomalyScore: 0, isAnomaly: false };
    }

    const windowTurnover = trades.reduce((sum, t) => sum + t.price * t.quantity, 0);
    const baseLiquidity = this.indicatorConfig.symbolLiquidityBase[symbol] || 1000000;
    const windowSeconds = TURNOVER_WINDOW_MS / 1000;
    const turnoverRate = (windowTurnover / baseLiquidity) * (3600 / windowSeconds);

    const history = this.historicalTurnover.get(symbol) || [];
    const anomalyScore = history.length >= 20
      ? calculateZScore(turnoverRate, calculateMean(history), calculateStdDev(history))
      : 0;

    history.push(turnoverRate);
    if (history.length > 100) {
      history.shift();
    }
    this.historicalTurnover.set(symbol, history);

    const isAnomaly = Math.abs(anomalyScore) > this.indicatorConfig.turnoverAnomalyThreshold;

    return { rate: turnoverRate, anomalyScore, isAnomaly };
  }

  private calculateLiquidityConsumption(
    state: SymbolCalculationState,
    symbol: string,
    timestamp: number
  ): { coefficient: number; stressLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' } {
    const trades = state.tradeWindow.getWindow(timestamp).filter(
      t => t.timestamp >= timestamp - LIQUIDITY_WINDOW_MS
    );
    const orders = state.orderWindow.getWindow(timestamp).filter(
      o => o.timestamp >= timestamp - LIQUIDITY_WINDOW_MS
    );

    const totalTradeVolume = trades.reduce((sum, t) => sum + t.quantity, 0);
    const totalOrderVolume = orders.reduce((sum, o) => sum + o.quantity, 0);
    
    const marketOrderVolume = orders
      .filter(o => o.orderType === 'MARKET')
      .reduce((sum, o) => sum + o.quantity, 0);

    const baseLiquidity = this.indicatorConfig.symbolLiquidityBase[symbol] || 1000000;
    const avgTradeSize = trades.length > 0 
      ? totalTradeVolume / trades.length 
      : 0;
    
    let priceImpact = 0;
    if (trades.length >= 2) {
      const sortedTrades = [...trades].sort((a, b) => a.timestamp - b.timestamp);
      const firstPrice = sortedTrades[0].price;
      const lastPrice = sortedTrades[sortedTrades.length - 1].price;
      if (firstPrice > 0) {
        priceImpact = Math.abs(lastPrice - firstPrice) / firstPrice;
      }
    }

    const marketOrderRatio = totalOrderVolume > 0 ? marketOrderVolume / totalOrderVolume : 0;
    
    let coefficient = 0;
    if (baseLiquidity > 0) {
      const volumeComponent = clamp(totalTradeVolume / (baseLiquidity / 10), 0, 1);
      const sizeComponent = clamp(avgTradeSize / (baseLiquidity / 1000), 0, 1);
      const impactComponent = clamp(priceImpact * 50, 0, 1);
      const urgencyComponent = marketOrderRatio;
      
      coefficient = (volumeComponent * 0.4 + sizeComponent * 0.2 + impactComponent * 0.2 + urgencyComponent * 0.2);
    }

    coefficient = clamp(coefficient, 0, 1);

    let stressLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' = 'LOW';
    if (coefficient >= WARNING_THRESHOLDS.LIQUIDITY_CRITICAL) {
      stressLevel = 'CRITICAL';
    } else if (coefficient >= WARNING_THRESHOLDS.LIQUIDITY_HIGH) {
      stressLevel = 'HIGH';
    } else if (coefficient >= WARNING_THRESHOLDS.LIQUIDITY_MEDIUM) {
      stressLevel = 'MEDIUM';
    }

    return { coefficient, stressLevel };
  }

  private calculateOrderBookImbalance(state: SymbolCalculationState): number {
    const { bidSize, askSize } = state.marketData;
    const totalSize = bidSize + askSize;
    if (totalSize === 0) return 0;
    return (askSize - bidSize) / totalSize;
  }

  private calculateTradeFlowRatio(state: SymbolCalculationState, timestamp: number): number {
    const recentTrades = state.tradeWindow.getWindow(timestamp).slice(-100);
    if (recentTrades.length === 0) return 0;

    const buyVolume = recentTrades
      .filter(t => t.side === 'BUY')
      .reduce((sum, t) => sum + t.quantity, 0);
    const sellVolume = recentTrades
      .filter(t => t.side === 'SELL')
      .reduce((sum, t) => sum + t.quantity, 0);

    const total = buyVolume + sellVolume;
    if (total === 0) return 0;

    return (buyVolume - sellVolume) / total;
  }

  private calculateOrderFrequency(state: SymbolCalculationState, timestamp: number): number {
    const recentOrders = state.orderWindow.getWindow(timestamp).filter(
      o => o.timestamp >= timestamp - ORDER_FREQ_WINDOW_MS
    );
    return recentOrders.length;
  }

  private calculateLargeOrderRatio(state: SymbolCalculationState, timestamp: number): number {
    const recentTrades = state.tradeWindow.getWindow(timestamp).slice(-100);
    if (recentTrades.length === 0) return 0;

    const largeOrders = recentTrades.filter(t => 
      t.price * t.quantity >= this.indicatorConfig.largeOrderThreshold
    );

    const largeOrderVolume = largeOrders.reduce((sum, t) => sum + t.quantity, 0);
    const totalVolume = recentTrades.reduce((sum, t) => sum + t.quantity, 0);

    return totalVolume > 0 ? largeOrderVolume / totalVolume : 0;
  }

  private determineWarningLevel(
    volatilityZScore: number,
    turnoverAnomaly: number,
    liquidityCoefficient: number,
    messages: string[]
  ): 'NORMAL' | 'CAUTION' | 'WARNING' | 'ALERT' {
    let level: 'NORMAL' | 'CAUTION' | 'WARNING' | 'ALERT' = 'NORMAL';
    const absVolatilityZ = Math.abs(volatilityZScore);
    const absTurnoverAnomaly = Math.abs(turnoverAnomaly);

    if (absVolatilityZ >= WARNING_THRESHOLDS.VOLATILITY_ZSCORE_ALERT) {
      level = 'ALERT';
      messages.push(`波动率极端异常 (Z-Score: ${volatilityZScore.toFixed(2)})`);
    } else if (absVolatilityZ >= WARNING_THRESHOLDS.VOLATILITY_ZSCORE_WARNING) {
      level = 'WARNING';
      messages.push(`波动率显著异常 (Z-Score: ${volatilityZScore.toFixed(2)})`);
    } else if (absVolatilityZ >= WARNING_THRESHOLDS.VOLATILITY_ZSCORE_CAUTION) {
      level = 'CAUTION';
      messages.push(`波动率轻度异常 (Z-Score: ${volatilityZScore.toFixed(2)})`);
    }

    if (absTurnoverAnomaly >= WARNING_THRESHOLDS.TURNOVER_ANOMALY_ALERT) {
      level = 'ALERT';
      messages.push(`换手率极端异常 (Anomaly Score: ${turnoverAnomaly.toFixed(2)})`);
    } else if (absTurnoverAnomaly >= WARNING_THRESHOLDS.TURNOVER_ANOMALY_WARNING) {
      level = maxWarningLevel(level, 'WARNING');
      messages.push(`换手率显著异常 (Anomaly Score: ${turnoverAnomaly.toFixed(2)})`);
    } else if (absTurnoverAnomaly >= WARNING_THRESHOLDS.TURNOVER_ANOMALY_CAUTION) {
      level = maxWarningLevel(level, 'CAUTION');
      messages.push(`换手率轻度异常 (Anomaly Score: ${turnoverAnomaly.toFixed(2)})`);
    }

    if (liquidityCoefficient >= WARNING_THRESHOLDS.LIQUIDITY_CRITICAL) {
      level = 'ALERT';
      messages.push(`流动性极度紧张 (Coefficient: ${(liquidityCoefficient * 100).toFixed(1)}%)`);
    } else if (liquidityCoefficient >= WARNING_THRESHOLDS.LIQUIDITY_HIGH) {
      level = maxWarningLevel(level, 'WARNING');
      messages.push(`流动性高度紧张 (Coefficient: ${(liquidityCoefficient * 100).toFixed(1)}%)`);
    } else if (liquidityCoefficient >= WARNING_THRESHOLDS.LIQUIDITY_MEDIUM) {
      level = maxWarningLevel(level, 'CAUTION');
      messages.push(`流动性中度紧张 (Coefficient: ${(liquidityCoefficient * 100).toFixed(1)}%)`);
    }

    return level;
  }

  public getSymbols(): string[] {
    return Array.from(this.symbolStates.keys());
  }

  public getWatermark(symbol: string): number {
    const state = this.symbolStates.get(symbol);
    return state ? state.watermark : 0;
  }

  public getWindowSize(symbol: string): {
    prices: number;
    trades: number;
    orders: number;
  } {
    const state = this.symbolStates.get(symbol);
    if (!state) {
      return { prices: 0, trades: 0, orders: 0 };
    }
    return {
      prices: state.priceWindow.size(),
      trades: state.tradeWindow.size(),
      orders: state.orderWindow.size(),
    };
  }

  public getDedupStats(): { total: number } {
    return { total: this.dedupSet.size() };
  }
}
