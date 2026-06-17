export interface OrderData {
  orderId: string;
  symbol: string;
  traderId: string;
  orderType: 'MARKET' | 'LIMIT' | 'STOP';
  side: 'BUY' | 'SELL';
  price: number;
  quantity: number;
  timestamp: number;
  status: 'NEW' | 'FILLED' | 'CANCELLED' | 'PARTIAL';
  filledQuantity?: number;
  avgFillPrice?: number;
  clientOrderId?: string;
}

export interface TradeData {
  tradeId: string;
  orderId: string;
  symbol: string;
  traderId: string;
  side: 'BUY' | 'SELL';
  price: number;
  quantity: number;
  timestamp: number;
  counterparty?: string;
}

export interface MarketData {
  symbol: string;
  lastPrice: number;
  bidPrice: number;
  askPrice: number;
  bidSize: number;
  askSize: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  timestamp: number;
}

export interface RiskIndicator {
  symbol: string;
  timestamp: number;
  calculationTime: number;
  
  intradayVolatility: number;
  intradayVolatilityPercent: number;
  volatilityZScore: number;
  
  turnoverRate: number;
  turnoverAnomalyScore: number;
  turnoverIsAnomaly: boolean;
  
  liquidityConsumptionCoefficient: number;
  liquidityStressLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  
  orderBookImbalance: number;
  tradeFlowRatio: number;
  
  orderFrequency: number;
  largeOrderRatio: number;
  
  warningLevel: 'NORMAL' | 'CAUTION' | 'WARNING' | 'ALERT';
  warningMessages: string[];
}

export interface AlertData {
  type: string;
  level: 'CAUTION' | 'WARNING' | 'ALERT';
  symbol: string;
  timestamp: number;
  messages: string[];
  indicators: {
    volatilityZScore: number;
    turnoverAnomalyScore: number;
    liquidityConsumptionCoefficient: number;
  };
}

export interface SymbolState {
  symbol: string;
  trades: TradeData[];
  orders: OrderData[];
  marketData: MarketData;
  lastUpdateTime: number;
  openPrice: number;
  highPrice: number;
  lowPrice: number;
  totalVolume: number;
  totalTurnover: number;
  priceHistory: { price: number; timestamp: number }[];
  tradeHistory: { quantity: number; price: number; timestamp: number }[];
}

export interface IndicatorConfig {
  volatilityWindowSize: number;
  volatilityThreshold: number;
  turnoverLookbackPeriod: number;
  turnoverAnomalyThreshold: number;
  liquidityWindowSize: number;
  largeOrderThreshold: number;
  symbolLiquidityBase: Record<string, number>;
}

export interface RedisConfig {
  host: string;
  port: number;
  password?: string;
  db?: number;
}

export interface ServiceConfig {
  ingestion: {
    httpPort: number;
    wsPort: number;
    maxConnections: number;
    rateLimitPerSecond: number;
  };
  calculation: {
    intervalMs: number;
    batchSize: number;
    workerThreads: number;
  };
  storage: {
    retentionDays: number;
    flushIntervalMs: number;
  };
  redis: RedisConfig;
  indicatorConfig: IndicatorConfig;
}

export type ChannelName = 
  | 'orders:raw'
  | 'trades:raw'
  | 'marketdata:raw'
  | 'indicators:computed'
  | 'alerts:triggered'
  | 'blackswan:events';

export type BlackSwanEventType = 
  | 'FLASH_CRASH'
  | 'FLASH_SURGE'
  | 'VOLATILITY_EXPLOSION'
  | 'LIQUIDITY_DRAIN'
  | 'ORDER_FLOOD'
  | 'WHALE_TRADE';

export interface BlackSwanEvent {
  eventId: string;
  eventType: BlackSwanEventType;
  symbol: string;
  timestamp: number;
  params: Record<string, number>;
  description: string;
}

export interface SliceAnalysisReport {
  reportId: string;
  generatedAt: number;
  eventType: BlackSwanEventType;
  symbol: string;
  eventTimestamp: number;
  windowBeforeMs: number;
  windowAfterMs: number;
  
  priceData: {
    before: { min: number; max: number; avg: number; last: number };
    after: { min: number; max: number; avg: number; first: number };
    maxDrawdown: number;
    maxGain: number;
    recoveryTimeMs: number | null;
  };
  
  indicatorData: {
    volatility: {
      before: { avg: number; max: number };
      after: { avg: number; max: number };
      peakZScore: number;
      peakTimeMs: number;
    };
    turnover: {
      before: { avg: number; max: number };
      after: { avg: number; max: number };
      peakAnomalyScore: number;
    };
    liquidity: {
      before: { avg: number; max: number };
      after: { avg: number; max: number };
      peakCoefficient: number;
    };
  };
  
  alertData: {
    firstAlertTimeMs: number;
    firstAlertLevel: string;
    alertCount: number;
    highestAlertLevel: string;
    alertTimeline: Array<{ timeMs: number; level: string; messages: string[] }>;
  };
  
  rawData: {
    marketDataPoints: number;
    tradeCount: number;
    orderCount: number;
  };
  
  summary: {
    responseTimeMs: number;
    detectionAccuracy: 'EXCELLENT' | 'GOOD' | 'FAIR' | 'POOR';
    riskLevel: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
    keyFindings: string[];
    thresholdOptimizationHints: string[];
  };
}
