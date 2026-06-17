import { SYMBOLS, TRADER_IDS, ORDER_TYPES, SIDES, BLACK_SWAN_DEFAULT_PARAMS, BLACK_SWAN_DESCRIPTIONS } from 'shared/constants';
import { OrderData, TradeData, MarketData, BlackSwanEvent, BlackSwanEventType } from 'shared/types';
import { generateId } from 'shared/utils';

const BASE_PRICES: Record<string, number> = {
  'BTCUSDT': 65000,
  'ETHUSDT': 3500,
  'BNBUSDT': 580,
  'SOLUSDT': 145,
  'XRPUSDT': 0.52,
  'ADAUSDT': 0.45,
  'DOGEUSDT': 0.12,
  'DOTUSDT': 7.2,
  'MATICUSDT': 0.85,
  'LINKUSDT': 14.5,
};

interface ActiveBlackSwanState {
  event: BlackSwanEvent;
  startTime: number;
  peakPrice: number;
  basePrice: number;
  currentPhase: 'build' | 'peak' | 'recovery';
  phaseProgress: number;
}

export class MarketDataGenerator {
  private symbolPrices: Map<string, number> = new Map();
  private symbolVolatility: Map<string, number> = new Map();
  private baseVolatility: Map<string, number> = new Map();
  private activeBlackSwans: Map<string, ActiveBlackSwanState> = new Map();
  private eventHistory: BlackSwanEvent[] = [];

  constructor() {
    for (const symbol of SYMBOLS) {
      const basePrice = BASE_PRICES[symbol] || 100;
      this.symbolPrices.set(symbol, basePrice);
      this.symbolVolatility.set(symbol, 0.001);
      this.baseVolatility.set(symbol, 0.001);
    }
  }

  public triggerBlackSwan(
    symbol: string,
    eventType: BlackSwanEventType,
    customParams?: Record<string, number>
  ): BlackSwanEvent {
    const defaultParams = BLACK_SWAN_DEFAULT_PARAMS[eventType];
    const params = { ...defaultParams, ...customParams };
    const now = Date.now();

    const event: BlackSwanEvent = {
      eventId: generateId('BS_'),
      eventType,
      symbol,
      timestamp: now,
      params,
      description: BLACK_SWAN_DESCRIPTIONS[eventType],
    };

    const basePrice = this.symbolPrices.get(symbol) || BASE_PRICES[symbol] || 100;

    const state: ActiveBlackSwanState = {
      event,
      startTime: now,
      peakPrice: basePrice,
      basePrice,
      currentPhase: 'build',
      phaseProgress: 0,
    };

    switch (eventType) {
      case 'FLASH_CRASH':
        state.peakPrice = basePrice * (1 - (params.priceDropPercent || 0.15));
        break;
      case 'FLASH_SURGE':
        state.peakPrice = basePrice * (1 + (params.priceSurgePercent || 0.2));
        break;
    }

    this.activeBlackSwans.set(symbol, state);
    this.eventHistory.push(event);

    console.log(`[BlackSwan] Triggered ${eventType} for ${symbol} - ${event.description}`);
    console.log(`[BlackSwan] Event ID: ${event.eventId}, Params: ${JSON.stringify(params)}`);

    return event;
  }

  public getActiveBlackSwans(): BlackSwanEvent[] {
    return Array.from(this.activeBlackSwans.values()).map(s => s.event);
  }

  public getEventHistory(): BlackSwanEvent[] {
    return [...this.eventHistory];
  }

  public getEventById(eventId: string): BlackSwanEvent | undefined {
    return this.eventHistory.find(e => e.eventId === eventId);
  }

  private applyBlackSwanEffects(symbol: string, price: number, timestamp: number): number {
    const state = this.activeBlackSwans.get(symbol);
    if (!state) return price;

    const { event, startTime, basePrice, peakPrice } = state;
    const params = event.params;
    const elapsed = timestamp - startTime;
    const durationMs = params.durationMs || 30000;

    if (elapsed > durationMs * 2) {
      this.activeBlackSwans.delete(symbol);
      this.symbolVolatility.set(symbol, this.baseVolatility.get(symbol) || 0.001);
      return price;
    }

    switch (event.eventType) {
      case 'FLASH_CRASH':
        return this.applyFlashCrash(state, price, elapsed, durationMs);
      case 'FLASH_SURGE':
        return this.applyFlashSurge(state, price, elapsed, durationMs);
      case 'VOLATILITY_EXPLOSION':
        return this.applyVolatilityExplosion(symbol, state, price, elapsed, durationMs);
      case 'LIQUIDITY_DRAIN':
        return this.applyLiquidityDrain(symbol, state, price, elapsed, durationMs);
      case 'ORDER_FLOOD':
      case 'WHALE_TRADE':
        return price;
      default:
        return price;
    }
  }

  private applyFlashCrash(
    state: ActiveBlackSwanState,
    currentPrice: number,
    elapsed: number,
    durationMs: number
  ): number {
    const { basePrice, peakPrice, event } = state;
    const recoveryPercent = event.params.recoveryPercent || 0.08;
    const recoveryPrice = peakPrice + basePrice * recoveryPercent;

    const crashDuration = durationMs * 0.3;
    const recoveryDuration = durationMs * 0.7;

    if (elapsed < crashDuration) {
      const progress = elapsed / crashDuration;
      const eased = 1 - Math.pow(1 - progress, 2);
      const targetPrice = basePrice + (peakPrice - basePrice) * eased;
      const noise = (Math.random() - 0.5) * (basePrice - peakPrice) * 0.1;
      return targetPrice + noise;
    } else {
      const recoveryProgress = (elapsed - crashDuration) / recoveryDuration;
      const eased = 1 - Math.pow(1 - recoveryProgress, 0.5);
      const targetPrice = peakPrice + (recoveryPrice - peakPrice) * eased;
      const noise = (Math.random() - 0.5) * (basePrice - peakPrice) * 0.05;
      return targetPrice + noise;
    }
  }

  private applyFlashSurge(
    state: ActiveBlackSwanState,
    currentPrice: number,
    elapsed: number,
    durationMs: number
  ): number {
    const { basePrice, peakPrice, event } = state;
    const recoveryPercent = event.params.recoveryPercent || 0.1;
    const recoveryPrice = peakPrice - basePrice * recoveryPercent;

    const surgeDuration = durationMs * 0.3;
    const recoveryDuration = durationMs * 0.7;

    if (elapsed < surgeDuration) {
      const progress = elapsed / surgeDuration;
      const eased = 1 - Math.pow(1 - progress, 2);
      const targetPrice = basePrice + (peakPrice - basePrice) * eased;
      const noise = (Math.random() - 0.5) * (peakPrice - basePrice) * 0.1;
      return targetPrice + noise;
    } else {
      const recoveryProgress = (elapsed - surgeDuration) / recoveryDuration;
      const eased = 1 - Math.pow(1 - recoveryProgress, 0.5);
      const targetPrice = peakPrice + (recoveryPrice - peakPrice) * eased;
      const noise = (Math.random() - 0.5) * (peakPrice - basePrice) * 0.05;
      return targetPrice + noise;
    }
  }

  private applyVolatilityExplosion(
    symbol: string,
    state: ActiveBlackSwanState,
    currentPrice: number,
    elapsed: number,
    durationMs: number
  ): number {
    const multiplier = state.event.params.volatilityMultiplier || 15;
    const baseVol = this.baseVolatility.get(symbol) || 0.001;

    const fadeIn = Math.min(elapsed / (durationMs * 0.2), 1);
    const fadeOut = elapsed > durationMs * 0.8 
      ? Math.max(0, 1 - (elapsed - durationMs * 0.8) / (durationMs * 0.2))
      : 1;
    const intensity = fadeIn * fadeOut;

    const currentVol = baseVol * (1 + (multiplier - 1) * intensity);
    this.symbolVolatility.set(symbol, currentVol);

    return currentPrice;
  }

  private applyLiquidityDrain(
    symbol: string,
    state: ActiveBlackSwanState,
    currentPrice: number,
    elapsed: number,
    durationMs: number
  ): number {
    const volumeMultiplier = state.event.params.volumeMultiplier || 5;
    
    const fadeIn = Math.min(elapsed / (durationMs * 0.15), 1);
    const fadeOut = elapsed > durationMs * 0.85
      ? Math.max(0, 1 - (elapsed - durationMs * 0.85) / (durationMs * 0.15))
      : 1;
    const intensity = fadeIn * fadeOut;

    const baseVol = this.baseVolatility.get(symbol) || 0.001;
    const boostedVol = baseVol * (1 + volumeMultiplier * 0.3 * intensity);
    this.symbolVolatility.set(symbol, boostedVol);

    return currentPrice;
  }

  public isBlackSwanActive(symbol: string, eventType?: BlackSwanEventType): boolean {
    const state = this.activeBlackSwans.get(symbol);
    if (!state) return false;
    if (eventType && state.event.eventType !== eventType) return false;
    return true;
  }

  public getBlackSwanIntensity(symbol: string): number {
    const state = this.activeBlackSwans.get(symbol);
    if (!state) return 0;
    const elapsed = Date.now() - state.startTime;
    const durationMs = state.event.params.durationMs || 30000;
    if (elapsed > durationMs * 2) return 0;
    
    const fadeIn = Math.min(elapsed / (durationMs * 0.3), 1);
    const fadeOut = elapsed > durationMs 
      ? Math.max(0, 1 - (elapsed - durationMs) / durationMs)
      : 1;
    return fadeIn * fadeOut;
  }

  public generateMarketData(symbol: string, timestamp: number): MarketData {
    const lastPrice = this.symbolPrices.get(symbol) || 100;
    const volatility = this.symbolVolatility.get(symbol) || 0.001;
    
    const drift = (Math.random() - 0.5) * 2 * volatility * lastPrice;
    let newPrice = Math.max(lastPrice + drift, lastPrice * 0.5);
    
    newPrice = this.applyBlackSwanEffects(symbol, newPrice, timestamp);
    
    this.symbolPrices.set(symbol, newPrice);
    
    const spread = newPrice * volatility * 2;
    const bidPrice = newPrice - spread / 2;
    const askPrice = newPrice + spread / 2;
    
    let bidSize = Math.random() * 1000 + 100;
    let askSize = Math.random() * 1000 + 100;

    if (this.isBlackSwanActive(symbol, 'LIQUIDITY_DRAIN')) {
      const intensity = this.getBlackSwanIntensity(symbol);
      bidSize *= (1 - intensity * 0.7);
      askSize *= (1 - intensity * 0.7);
    }

    const priceHistory = this.getPriceHistory(symbol);
    const high24h = Math.max(...priceHistory, newPrice);
    const low24h = Math.min(...priceHistory, newPrice);
    let volume24h = Math.random() * 1000000 + 100000;

    if (this.isBlackSwanActive(symbol, 'LIQUIDITY_DRAIN')) {
      const intensity = this.getBlackSwanIntensity(symbol);
      volume24h *= (1 + intensity * 3);
    }

    return {
      symbol,
      lastPrice: this.roundPrice(symbol, newPrice),
      bidPrice: this.roundPrice(symbol, bidPrice),
      askPrice: this.roundPrice(symbol, askPrice),
      bidSize: Math.round(bidSize * 100) / 100,
      askSize: Math.round(askSize * 100) / 100,
      high24h: this.roundPrice(symbol, high24h),
      low24h: this.roundPrice(symbol, low24h),
      volume24h: Math.round(volume24h),
      timestamp,
    };
  }

  public generateOrder(symbol: string, timestamp: number, isAnomaly: boolean = false): OrderData {
    const price = this.symbolPrices.get(symbol) || 100;
    const volatility = this.symbolVolatility.get(symbol) || 0.001;
    
    const side = SIDES[Math.floor(Math.random() * SIDES.length)];
    const orderType = ORDER_TYPES[Math.floor(Math.random() * ORDER_TYPES.length)];
    
    let priceOffset = (Math.random() - 0.5) * volatility * price * 4;
    let quantity = Math.random() * 10 + 0.1;
    
    if (isAnomaly) {
      priceOffset = (Math.random() - 0.5) * volatility * price * 20;
      quantity = Math.random() * 1000 + 100;
    }

    if (this.isBlackSwanActive(symbol, 'ORDER_FLOOD')) {
      const intensity = this.getBlackSwanIntensity(symbol);
      quantity *= (1 + intensity * 2);
    }

    if (this.isBlackSwanActive(symbol, 'LIQUIDITY_DRAIN')) {
      const intensity = this.getBlackSwanIntensity(symbol);
      quantity *= (1 + intensity * 5);
    }
    
    const orderPrice = Math.max(price + priceOffset, price * 0.1);

    return {
      orderId: generateId('ORD_'),
      symbol,
      traderId: TRADER_IDS[Math.floor(Math.random() * TRADER_IDS.length)],
      orderType,
      side,
      price: this.roundPrice(symbol, orderPrice),
      quantity: Math.round(quantity * 100) / 100,
      timestamp,
      status: 'NEW',
    };
  }

  public generateWhaleOrder(symbol: string, timestamp: number, sizeMultiplier: number = 50): OrderData {
    const price = this.symbolPrices.get(symbol) || 100;
    const side = Math.random() > 0.5 ? 'BUY' : 'SELL';
    const baseQuantity = Math.random() * 10 + 1;
    const quantity = baseQuantity * sizeMultiplier;

    const priceOffset = side === 'BUY' 
      ? Math.random() * price * 0.005 
      : -Math.random() * price * 0.005;

    return {
      orderId: generateId('WHALE_'),
      symbol,
      traderId: 'WHALE_001',
      orderType: 'MARKET',
      side,
      price: this.roundPrice(symbol, price + priceOffset),
      quantity: Math.round(quantity * 100) / 100,
      timestamp,
      status: 'NEW',
    };
  }

  public generateTradeFromOrder(order: OrderData, timestamp: number): TradeData {
    const fillPrice = order.price;
    const fillQuantity = order.quantity * (0.8 + Math.random() * 0.2);
    
    return {
      tradeId: generateId('TRD_'),
      orderId: order.orderId,
      symbol: order.symbol,
      traderId: order.traderId,
      side: order.side,
      price: fillPrice,
      quantity: Math.round(fillQuantity * 100) / 100,
      timestamp,
      counterparty: TRADER_IDS[Math.floor(Math.random() * TRADER_IDS.length)],
    };
  }

  public induceVolatilitySpike(symbol: string, factor: number = 5): void {
    const currentVol = this.symbolVolatility.get(symbol) || 0.001;
    this.symbolVolatility.set(symbol, currentVol * factor);
    
    setTimeout(() => {
      this.symbolVolatility.set(symbol, this.baseVolatility.get(symbol) || 0.001);
    }, 10000);
  }

  public inducePriceCrash(symbol: string, percentage: number = 0.1): void {
    const currentPrice = this.symbolPrices.get(symbol) || 100;
    this.symbolPrices.set(symbol, currentPrice * (1 - percentage));
  }

  public inducePriceSurge(symbol: string, percentage: number = 0.1): void {
    const currentPrice = this.symbolPrices.get(symbol) || 100;
    this.symbolPrices.set(symbol, currentPrice * (1 + percentage));
  }

  public getCurrentPrice(symbol: string): number {
    return this.symbolPrices.get(symbol) || 100;
  }

  private getPriceHistory(symbol: string): number[] {
    const basePrice = BASE_PRICES[symbol] || 100;
    const history: number[] = [];
    let price = basePrice;
    
    for (let i = 0; i < 100; i++) {
      const change = (Math.random() - 0.5) * 0.01 * price;
      price += change;
      history.push(price);
    }
    
    return history;
  }

  private roundPrice(symbol: string, price: number): number {
    const basePrice = BASE_PRICES[symbol] || 100;
    if (basePrice >= 1000) {
      return Math.round(price * 100) / 100;
    } else if (basePrice >= 1) {
      return Math.round(price * 1000) / 1000;
    } else {
      return Math.round(price * 100000) / 100000;
    }
  }
}
