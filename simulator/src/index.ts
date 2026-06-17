import WebSocket from 'ws';
import axios from 'axios';
import { SYMBOLS, CHANNELS, BLACK_SWAN_EVENT_TYPES, BLACK_SWAN_DEFAULT_PARAMS } from 'shared/constants';
import { OrderData, TradeData, MarketData, BlackSwanEvent, BlackSwanEventType } from 'shared/types';
import { MarketDataGenerator } from './market-generator';
import { RedisClient } from 'shared/redis-client';

const INGESTION_HTTP_URL = 'http://localhost:3001';
const INGESTION_WS_URL = 'ws://localhost:3002';

interface SimulatorConfig {
  mode: 'http' | 'ws';
  ordersPerSecond: number;
  tradesPerSecond: number;
  marketDataPerSecond: number;
  anomalyProbability: number;
  batchSize: number;
  durationMs: number;
  blackSwanIntervalMs: number;
  blackSwanTypes: BlackSwanEventType[];
  enableBlackSwan: boolean;
}

const DEFAULT_CONFIG: SimulatorConfig = {
  mode: 'http',
  ordersPerSecond: 50,
  tradesPerSecond: 30,
  marketDataPerSecond: 10,
  anomalyProbability: 0.05,
  batchSize: 10,
  durationMs: 0,
  blackSwanIntervalMs: 120000,
  blackSwanTypes: [...BLACK_SWAN_EVENT_TYPES],
  enableBlackSwan: false,
};

class DataSimulator {
  private generator: MarketDataGenerator;
  private config: SimulatorConfig;
  private ws: WebSocket | null = null;
  private redisClient: RedisClient | null = null;
  private orderBuffer: OrderData[] = [];
  private tradeBuffer: TradeData[] = [];
  private marketDataBuffer: MarketData[] = [];
  private isRunning: boolean = false;
  private stats: {
    ordersSent: number;
    tradesSent: number;
    marketDataSent: number;
    anomaliesTriggered: number;
    blackSwansTriggered: number;
    errors: number;
    startTime: number;
  };

  constructor(customConfig?: Partial<SimulatorConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...customConfig };
    this.generator = new MarketDataGenerator();
    this.stats = {
      ordersSent: 0,
      tradesSent: 0,
      marketDataSent: 0,
      anomaliesTriggered: 0,
      blackSwansTriggered: 0,
      errors: 0,
      startTime: Date.now(),
    };
  }

  public async start(): Promise<void> {
    console.log('[Simulator] Starting data simulator...');
    console.log(`[Simulator] Mode: ${this.config.mode}, ` +
      `Orders/s: ${this.config.ordersPerSecond}, ` +
      `Trades/s: ${this.config.tradesPerSecond}, ` +
      `MarketData/s: ${this.config.marketDataPerSecond}`);
    
    if (this.config.enableBlackSwan) {
      console.log(`[Simulator] Black Swan enabled, interval: ${this.config.blackSwanIntervalMs / 1000}s`);
      console.log(`[Simulator] Black Swan types: ${this.config.blackSwanTypes.join(', ')}`);
    }

    this.isRunning = true;
    this.stats.startTime = Date.now();

    if (this.config.mode === 'ws') {
      await this.connectWebSocket();
    }

    try {
      this.redisClient = RedisClient.getInstance();
      await this.redisClient.connect();
      console.log('[Simulator] Redis connected for black swan events');
    } catch (err) {
      console.warn('[Simulator] Redis not available, black swan events will not be published');
    }

    this.startDataGeneration();
    this.startFlusher();
    this.startStatsLogger();
    this.startAnomalySimulator();
    
    if (this.config.enableBlackSwan) {
      this.startBlackSwanSimulator();
    }

    if (this.config.durationMs > 0) {
      setTimeout(() => {
        this.stop();
      }, this.config.durationMs);
    }

    console.log('[Simulator] Started successfully');
  }

  public stop(): void {
    console.log('[Simulator] Stopping...');
    this.isRunning = false;
    
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    if (this.redisClient) {
      this.redisClient.disconnect().catch(() => {});
    }

    this.flushAll();
    this.printFinalStats();
  }

  public triggerBlackSwan(
    symbol: string,
    eventType: BlackSwanEventType,
    customParams?: Record<string, number>
  ): BlackSwanEvent {
    const event = this.generator.triggerBlackSwan(symbol, eventType, customParams);
    this.stats.blackSwansTriggered++;
    this.publishBlackSwanEvent(event);
    
    if (eventType === 'WHALE_TRADE') {
      this.generateWhaleTrades(symbol, event);
    }
    
    if (eventType === 'ORDER_FLOOD') {
      this.generateOrderFlood(symbol, event);
    }
    
    return event;
  }

  private generateWhaleTrades(symbol: string, event: BlackSwanEvent): void {
    const numTrades = event.params.numTrades || 5;
    const intervalMs = event.params.intervalMs || 1000;
    const sizeMultiplier = event.params.tradeSizeMultiplier || 50;
    
    let count = 0;
    const interval = setInterval(() => {
      if (!this.isRunning || count >= numTrades) {
        clearInterval(interval);
        return;
      }
      
      const timestamp = Date.now();
      const whaleOrder = this.generator.generateWhaleOrder(symbol, timestamp, sizeMultiplier);
      this.orderBuffer.push(whaleOrder);
      this.stats.ordersSent++;
      
      const whaleTrade = this.generator.generateTradeFromOrder(whaleOrder, timestamp);
      this.tradeBuffer.push(whaleTrade);
      this.stats.tradesSent++;
      
      count++;
      console.log(`[BlackSwan] Whale trade ${count}/${numTrades}: ${symbol} ${whaleOrder.side} ${whaleOrder.quantity}`);
    }, intervalMs);
  }

  private generateOrderFlood(symbol: string, event: BlackSwanEvent): void {
    const durationMs = event.params.durationMs || 60000;
    const baseRate = this.config.ordersPerSecond;
    const multiplier = event.params.orderRateMultiplier || 20;
    
    const startTime = Date.now();
    const interval = setInterval(() => {
      if (!this.isRunning || Date.now() - startTime > durationMs) {
        clearInterval(interval);
        return;
      }
      
      const timestamp = Date.now();
      const batchSize = Math.floor(baseRate * multiplier / 10);
      
      for (let i = 0; i < batchSize; i++) {
        const order = this.generator.generateOrder(symbol, timestamp + i, false);
        this.orderBuffer.push(order);
        this.stats.ordersSent++;
      }
    }, 100);
  }

  private async publishBlackSwanEvent(event: BlackSwanEvent): Promise<void> {
    if (!this.redisClient) return;
    
    try {
      await this.redisClient.publish(CHANNELS['blackswan:events'], event);
      await this.redisClient.lPush('blackswan:history', event);
      await this.redisClient.expire('blackswan:history', 86400 * 7);
    } catch (err) {
      console.error('[Simulator] Error publishing black swan event:', err);
    }
  }

  private async connectWebSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(INGESTION_WS_URL);

      this.ws.on('open', () => {
        console.log('[Simulator] WebSocket connected');
        resolve();
      });

      this.ws.on('message', (data: string) => {
        // Handle ACK messages if needed
      });

      this.ws.on('error', (err) => {
        console.error('[Simulator] WebSocket error:', err);
        this.stats.errors++;
        reject(err);
      });

      this.ws.on('close', () => {
        console.log('[Simulator] WebSocket disconnected');
        if (this.isRunning) {
          setTimeout(() => this.connectWebSocket(), 3000);
        }
      });
    });
  }

  private startDataGeneration(): void {
    const orderInterval = 1000 / this.config.ordersPerSecond;
    const tradeInterval = 1000 / this.config.tradesPerSecond;
    const marketDataInterval = 1000 / this.config.marketDataPerSecond;

    setInterval(() => {
      if (!this.isRunning) return;
      this.generateOrder();
    }, orderInterval);

    setInterval(() => {
      if (!this.isRunning) return;
      this.generateTrade();
    }, tradeInterval);

    setInterval(() => {
      if (!this.isRunning) return;
      this.generateMarketData();
    }, marketDataInterval);
  }

  private generateOrder(): void {
    const symbol = SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
    const isAnomaly = Math.random() < this.config.anomalyProbability;
    const timestamp = Date.now();
    
    const order = this.generator.generateOrder(symbol, timestamp, isAnomaly);
    this.orderBuffer.push(order);
    this.stats.ordersSent++;

    if (isAnomaly) {
      this.stats.anomaliesTriggered++;
      console.log(`[Simulator] Anomaly order generated: ${symbol} ${order.side} ${order.quantity} @ ${order.price}`);
    }
  }

  private generateTrade(): void {
    if (this.orderBuffer.length === 0) return;
    
    const order = this.orderBuffer[Math.floor(Math.random() * this.orderBuffer.length)];
    const timestamp = Date.now();
    
    const trade = this.generator.generateTradeFromOrder(order, timestamp);
    this.tradeBuffer.push(trade);
    this.stats.tradesSent++;
  }

  private generateMarketData(): void {
    const symbol = SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
    const timestamp = Date.now();
    
    const md = this.generator.generateMarketData(symbol, timestamp);
    this.marketDataBuffer.push(md);
    this.stats.marketDataSent++;
  }

  private startAnomalySimulator(): void {
    setInterval(() => {
      if (!this.isRunning) return;
      if (Math.random() < 0.1) {
        const symbol = SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
        const anomalyType = Math.floor(Math.random() * 3);
        
        switch (anomalyType) {
          case 0:
            this.generator.induceVolatilitySpike(symbol, 10);
            console.log(`[Simulator] Volatility spike induced for ${symbol}`);
            break;
          case 1:
            this.generator.inducePriceCrash(symbol, 0.15);
            console.log(`[Simulator] Price crash induced for ${symbol}`);
            break;
          case 2:
            this.generator.inducePriceSurge(symbol, 0.15);
            console.log(`[Simulator] Price surge induced for ${symbol}`);
            break;
        }
        this.stats.anomaliesTriggered++;
      }
    }, 30000);
  }

  private startBlackSwanSimulator(): void {
    setInterval(() => {
      if (!this.isRunning) return;
      
      const symbol = SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)];
      const eventType = this.config.blackSwanTypes[
        Math.floor(Math.random() * this.config.blackSwanTypes.length)
      ];
      
      this.triggerBlackSwan(symbol, eventType);
    }, this.config.blackSwanIntervalMs);
  }

  private startFlusher(): void {
    setInterval(() => {
      this.flushAll();
    }, 50);
  }

  private async flushAll(): Promise<void> {
    try {
      if (this.orderBuffer.length >= this.config.batchSize) {
        const orders = [...this.orderBuffer];
        this.orderBuffer = [];
        await this.sendOrders(orders);
      }

      if (this.tradeBuffer.length >= this.config.batchSize) {
        const trades = [...this.tradeBuffer];
        this.tradeBuffer = [];
        await this.sendTrades(trades);
      }

      if (this.marketDataBuffer.length >= this.config.batchSize) {
        const mdList = [...this.marketDataBuffer];
        this.marketDataBuffer = [];
        await this.sendMarketData(mdList);
      }
    } catch (err) {
      this.stats.errors++;
      console.error('[Simulator] Error flushing data:', err);
    }
  }

  private async sendOrders(orders: OrderData[]): Promise<void> {
    if (this.config.mode === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'orders', data: orders }));
    } else {
      try {
        await axios.post(`${INGESTION_HTTP_URL}/api/v1/orders/batch`, orders, {
          timeout: 5000,
        });
      } catch (err) {
        this.stats.errors++;
        this.orderBuffer.unshift(...orders);
      }
    }
  }

  private async sendTrades(trades: TradeData[]): Promise<void> {
    if (this.config.mode === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'trades', data: trades }));
    } else {
      try {
        await axios.post(`${INGESTION_HTTP_URL}/api/v1/trades/batch`, trades, {
          timeout: 5000,
        });
      } catch (err) {
        this.stats.errors++;
        this.tradeBuffer.unshift(...trades);
      }
    }
  }

  private async sendMarketData(mdList: MarketData[]): Promise<void> {
    if (this.config.mode === 'ws' && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'marketdata', data: mdList }));
    } else {
      try {
        await axios.post(`${INGESTION_HTTP_URL}/api/v1/marketdata/batch`, mdList, {
          timeout: 5000,
        });
      } catch (err) {
        this.stats.errors++;
        this.marketDataBuffer.unshift(...mdList);
      }
    }
  }

  private startStatsLogger(): void {
    setInterval(() => {
      const uptime = Date.now() - this.stats.startTime;
      const totalSent = this.stats.ordersSent + this.stats.tradesSent + this.stats.marketDataSent;
      const msgPerSecond = totalSent / (uptime / 1000);
      
      console.log(`[Simulator] Stats - Orders: ${this.stats.ordersSent}, ` +
        `Trades: ${this.stats.tradesSent}, ` +
        `MarketData: ${this.stats.marketDataSent}, ` +
        `Anomalies: ${this.stats.anomaliesTriggered}, ` +
        `BlackSwans: ${this.stats.blackSwansTriggered}, ` +
        `Errors: ${this.stats.errors}, ` +
        `Rate: ${msgPerSecond.toFixed(2)}/s`);
    }, 10000);
  }

  private printFinalStats(): void {
    const uptime = Date.now() - this.stats.startTime;
    const totalSent = this.stats.ordersSent + this.stats.tradesSent + this.stats.marketDataSent;
    const msgPerSecond = totalSent / (uptime / 1000);

    console.log('\n[Simulator] Final Stats:');
    console.log('=' .repeat(50));
    console.log(`Uptime: ${(uptime / 1000).toFixed(2)}s`);
    console.log(`Total Orders Sent: ${this.stats.ordersSent}`);
    console.log(`Total Trades Sent: ${this.stats.tradesSent}`);
    console.log(`Total MarketData Sent: ${this.stats.marketDataSent}`);
    console.log(`Total Messages: ${totalSent}`);
    console.log(`Anomalies Triggered: ${this.stats.anomaliesTriggered}`);
    console.log(`Black Swans Triggered: ${this.stats.blackSwansTriggered}`);
    console.log(`Errors: ${this.stats.errors}`);
    console.log(`Average Rate: ${msgPerSecond.toFixed(2)} msg/s`);
    console.log('=' .repeat(50));
  }
}

function parseArgs(): Partial<SimulatorConfig> {
  const args = process.argv.slice(2);
  const config: Partial<SimulatorConfig> = {};

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--mode':
      case '-m':
        config.mode = args[++i] as 'http' | 'ws';
        break;
      case '--orders':
      case '-o':
        config.ordersPerSecond = parseInt(args[++i]);
        break;
      case '--trades':
      case '-t':
        config.tradesPerSecond = parseInt(args[++i]);
        break;
      case '--market':
      case '-k':
        config.marketDataPerSecond = parseInt(args[++i]);
        break;
      case '--anomaly':
      case '-a':
        config.anomalyProbability = parseFloat(args[++i]);
        break;
      case '--batch':
      case '-b':
        config.batchSize = parseInt(args[++i]);
        break;
      case '--duration':
      case '-d':
        config.durationMs = parseInt(args[++i]) * 1000;
        break;
      case '--blackswan':
      case '-s':
        config.enableBlackSwan = true;
        break;
      case '--blackswan-interval':
        config.blackSwanIntervalMs = parseInt(args[++i]) * 1000;
        config.enableBlackSwan = true;
        break;
      case '--blackswan-types':
        const typesStr = args[++i];
        config.blackSwanTypes = typesStr.split(',') as BlackSwanEventType[];
        config.enableBlackSwan = true;
        break;
      case '--help':
      case '-h':
        printHelp();
        process.exit(0);
        break;
    }
  }

  return config;
}

function printHelp(): void {
  console.log('高频模拟交易数据流模拟器');
  console.log('');
  console.log('用法: npm start [选项]');
  console.log('');
  console.log('基础选项:');
  console.log('  -m, --mode <http|ws>              发送模式 (默认: http)');
  console.log('  -o, --orders <数量>               每秒订单数 (默认: 50)');
  console.log('  -t, --trades <数量>               每秒成交数 (默认: 30)');
  console.log('  -k, --market <数量>               每秒行情数 (默认: 10)');
  console.log('  -a, --anomaly <概率>              异常订单概率 0-1 (默认: 0.05)');
  console.log('  -b, --batch <大小>                批处理大小 (默认: 10)');
  console.log('  -d, --duration <秒>               运行时长 (默认: 无限)');
  console.log('');
  console.log('黑天鹅事件选项:');
  console.log('  -s, --blackswan                   启用黑天鹅事件模拟');
  console.log('  --blackswan-interval <秒>         黑天鹅事件间隔 (默认: 120)');
  console.log('  --blackswan-types <类型列表>      指定事件类型，逗号分隔');
  console.log('                                    可选类型: FLASH_CRASH, FLASH_SURGE,');
  console.log('                                    VOLATILITY_EXPLOSION, LIQUIDITY_DRAIN,');
  console.log('                                    ORDER_FLOOD, WHALE_TRADE');
  console.log('');
  console.log('示例:');
  console.log('  npm start -- -m ws -o 100 -t 60 -k 20');
  console.log('  npm start -- -s --blackswan-interval 60');
  console.log('  npm start -- -s --blackswan-types FLASH_CRASH,VOLATILITY_EXPLOSION');
  console.log('');
  console.log('黑天鹅事件说明:');
  console.log('  FLASH_CRASH      - 闪崩：价格短时间内大幅下跌后部分恢复');
  console.log('  FLASH_SURGE      - 闪涨：价格短时间内大幅上涨后部分回落');
  console.log('  VOLATILITY_EXPLOSION - 波动率爆炸：市场波动率瞬间放大数倍');
  console.log('  LIQUIDITY_DRAIN  - 流动性枯竭：大额交易持续消耗市场流动性');
  console.log('  ORDER_FLOOD      - 订单洪水：大量订单涌入市场');
  console.log('  WHALE_TRADE      - 鲸鱼交易：单笔或多笔超大额交易');
}

const args = parseArgs();
const simulator = new DataSimulator(args);

simulator.start().catch((err) => {
  console.error('[Simulator] Failed to start:', err);
  process.exit(1);
});

process.on('SIGINT', () => {
  console.log('\n[Simulator] Received SIGINT, stopping...');
  simulator.stop();
  process.exit(0);
});

export { DataSimulator };
