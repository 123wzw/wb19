import { IndicatorConfig, ServiceConfig, ChannelName, BlackSwanEventType } from './types';

export const CHANNELS: Record<ChannelName, string> = {
  'orders:raw': 'orders:raw',
  'trades:raw': 'trades:raw',
  'marketdata:raw': 'marketdata:raw',
  'indicators:computed': 'indicators:computed',
  'alerts:triggered': 'alerts:triggered',
  'blackswan:events': 'blackswan:events',
};

export const DEFAULT_INDICATOR_CONFIG: IndicatorConfig = {
  volatilityWindowSize: 100,
  volatilityThreshold: 0.03,
  turnoverLookbackPeriod: 3600000,
  turnoverAnomalyThreshold: 3.0,
  liquidityWindowSize: 50,
  largeOrderThreshold: 100000,
  symbolLiquidityBase: {
    'BTCUSDT': 10000000,
    'ETHUSDT': 5000000,
    'BNBUSDT': 2000000,
    'SOLUSDT': 1500000,
    'XRPUSDT': 1000000,
    'ADAUSDT': 800000,
    'DOGEUSDT': 500000,
    'DOTUSDT': 400000,
    'MATICUSDT': 300000,
    'LINKUSDT': 250000,
  },
};

export const DEFAULT_SERVICE_CONFIG: ServiceConfig = {
  ingestion: {
    httpPort: 3001,
    wsPort: 3002,
    maxConnections: 10000,
    rateLimitPerSecond: 100000,
  },
  calculation: {
    intervalMs: 100,
    batchSize: 1000,
    workerThreads: 4,
  },
  storage: {
    retentionDays: 30,
    flushIntervalMs: 1000,
  },
  redis: {
    host: '127.0.0.1',
    port: 6379,
    db: 0,
  },
  indicatorConfig: DEFAULT_INDICATOR_CONFIG,
};

export const WARNING_THRESHOLDS = {
  VOLATILITY_ZSCORE_CAUTION: 2.0,
  VOLATILITY_ZSCORE_WARNING: 3.0,
  VOLATILITY_ZSCORE_ALERT: 4.0,
  TURNOVER_ANOMALY_CAUTION: 2.0,
  TURNOVER_ANOMALY_WARNING: 3.0,
  TURNOVER_ANOMALY_ALERT: 4.0,
  LIQUIDITY_CRITICAL: 0.8,
  LIQUIDITY_HIGH: 0.6,
  LIQUIDITY_MEDIUM: 0.4,
};

export const SYMBOLS = [
  'BTCUSDT', 'ETHUSDT', 'BNBUSDT', 'SOLUSDT', 'XRPUSDT',
  'ADAUSDT', 'DOGEUSDT', 'DOTUSDT', 'MATICUSDT', 'LINKUSDT',
];

export const TRADER_IDS = Array.from({ length: 50 }, (_, i) => `TRADER_${String(i + 1).padStart(4, '0')}`);

export const ORDER_TYPES: Array<'MARKET' | 'LIMIT' | 'STOP'> = ['MARKET', 'LIMIT', 'STOP'];
export const SIDES: Array<'BUY' | 'SELL'> = ['BUY', 'SELL'];

export const BLACK_SWAN_EVENT_TYPES: BlackSwanEventType[] = [
  'FLASH_CRASH',
  'FLASH_SURGE',
  'VOLATILITY_EXPLOSION',
  'LIQUIDITY_DRAIN',
  'ORDER_FLOOD',
  'WHALE_TRADE',
];

export const BLACK_SWAN_DEFAULT_PARAMS: Record<BlackSwanEventType, Record<string, number>> = {
  FLASH_CRASH: {
    priceDropPercent: 0.15,
    durationMs: 30000,
    recoveryPercent: 0.08,
  },
  FLASH_SURGE: {
    priceSurgePercent: 0.2,
    durationMs: 30000,
    recoveryPercent: 0.1,
  },
  VOLATILITY_EXPLOSION: {
    volatilityMultiplier: 15,
    durationMs: 60000,
  },
  LIQUIDITY_DRAIN: {
    volumeMultiplier: 5,
    orderSizeMultiplier: 10,
    durationMs: 120000,
  },
  ORDER_FLOOD: {
    orderRateMultiplier: 20,
    durationMs: 60000,
  },
  WHALE_TRADE: {
    tradeSizeMultiplier: 50,
    numTrades: 5,
    intervalMs: 1000,
  },
};

export const BLACK_SWAN_DESCRIPTIONS: Record<BlackSwanEventType, string> = {
  FLASH_CRASH: '闪崩 - 价格在短时间内大幅下跌后部分恢复',
  FLASH_SURGE: '闪涨 - 价格在短时间内大幅上涨后部分回落',
  VOLATILITY_EXPLOSION: '波动率爆炸 - 市场波动率瞬间放大数倍',
  LIQUIDITY_DRAIN: '流动性枯竭 - 大额交易持续消耗市场流动性',
  ORDER_FLOOD: '订单洪水 - 大量订单涌入市场',
  WHALE_TRADE: '鲸鱼交易 - 单笔或多笔超大额交易',
};
