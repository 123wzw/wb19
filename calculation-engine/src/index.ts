import { Worker, isMainThread, parentPort, workerData } from 'worker_threads';
import { DEFAULT_SERVICE_CONFIG, SYMBOLS, CHANNELS } from 'shared/constants';
import { OrderData, TradeData, MarketData, RiskIndicator, AlertData } from 'shared/types';
import { RedisClient } from 'shared/redis-client';
import { IndicatorCalculator } from './indicator-calculator';
import { DedupSet } from 'shared/ordered-window';

const config = DEFAULT_SERVICE_CONFIG.calculation;

function streamMessageToString(value: string | Buffer): string {
  return Buffer.isBuffer(value) ? value.toString('utf-8') : value;
}

class CalculationEngine {
  private redisClient: RedisClient;
  private calculator: IndicatorCalculator;
  private lastIds: Record<string, string> = {
    [CHANNELS['orders:raw']]: '0',
    [CHANNELS['trades:raw']]: '0',
    [CHANNELS['marketdata:raw']]: '0',
  };
  private isProcessing: boolean = false;
  private dedupSet: DedupSet;
  private stats: {
    ordersProcessed: number;
    tradesProcessed: number;
    marketDataProcessed: number;
    duplicateMessages: number;
    indicatorsCalculated: number;
    errors: number;
    startTime: number;
  };

  constructor() {
    this.redisClient = RedisClient.getInstance();
    this.calculator = new IndicatorCalculator();
    this.dedupSet = new DedupSet(500000, 600000);
    this.stats = {
      ordersProcessed: 0,
      tradesProcessed: 0,
      marketDataProcessed: 0,
      duplicateMessages: 0,
      indicatorsCalculated: 0,
      errors: 0,
      startTime: Date.now(),
    };
  }

  public async start(): Promise<void> {
    await this.redisClient.connect();
    await this.initializeStreamPositions();
    
    this.startProcessingLoop();
    this.startCalculationLoop();
    this.startStatsLogger();

    console.log('[Calculation] Engine started with Stream-based consumption');
  }

  private async initializeStreamPositions(): Promise<void> {
    const client = this.redisClient.getClient();
    
    for (const channel of Object.values(CHANNELS)) {
      try {
        const info = await client.xInfoStream(channel);
        if (info && info.lastGeneratedId) {
          this.lastIds[channel] = info.lastGeneratedId;
        }
      } catch {
        this.lastIds[channel] = '0';
      }
    }
    
    console.log('[Calculation] Stream positions initialized');
  }

  private startProcessingLoop(): void {
    const processInterval = Math.max(config.intervalMs, 10);
    
    setInterval(async () => {
      if (!this.isProcessing) {
        await this.processStreams();
      }
    }, processInterval);
  }

  private async processStreams(): Promise<void> {
    this.isProcessing = true;

    try {
      const client = this.redisClient.getClient();
      const streams = Object.values(CHANNELS).filter(c => 
        c === CHANNELS['orders:raw'] || 
        c === CHANNELS['trades:raw'] || 
        c === CHANNELS['marketdata:raw']
      );

      const streamKeys = streams.map(s => ({ key: s, id: this.lastIds[s] }));
      
      const results = await client.xRead(
        streamKeys as any,
        {
          COUNT: config.batchSize,
          BLOCK: 10,
        }
      );

      if (results && results.length > 0) {
        for (const streamResult of results) {
          const streamName = streamMessageToString(streamResult.name);
          const messages = streamResult.messages;
          
          if (messages.length > 0) {
            await this.processStreamMessages(streamName, messages);
            const lastId = streamMessageToString(messages[messages.length - 1].id);
            this.lastIds[streamName] = lastId;
          }
        }
      }
    } catch (err) {
      this.stats.errors++;
      if (err instanceof Error && !err.message.includes('timeout')) {
        console.error('[Calculation] Error processing streams:', err);
      }
    } finally {
      this.isProcessing = false;
    }
  }

  private async processStreamMessages(
    streamName: string,
    messages: { id: string | Buffer; message: { [x: string]: string | Buffer } }[]
  ): Promise<void> {
    const orders: OrderData[] = [];
    const trades: TradeData[] = [];
    const marketDataList: MarketData[] = [];

    for (const msg of messages) {
      try {
        const msgId = streamMessageToString(msg.id);
        const dataStr = streamMessageToString(msg.message['data']);
        if (!dataStr) continue;

        const dedupKey = `${streamName}:${msgId}`;
        if (this.dedupSet.has(dedupKey)) {
          this.stats.duplicateMessages++;
          continue;
        }
        this.dedupSet.add(dedupKey, Date.now());

        const data = JSON.parse(dataStr);

        switch (streamName) {
          case CHANNELS['orders:raw']:
            orders.push(data as OrderData);
            break;
          case CHANNELS['trades:raw']:
            trades.push(data as TradeData);
            break;
          case CHANNELS['marketdata:raw']:
            marketDataList.push(data as MarketData);
            break;
        }
      } catch (err) {
        this.stats.errors++;
        console.error('[Calculation] Error parsing message:', err);
      }
    }

    orders.sort((a, b) => a.timestamp - b.timestamp);
    trades.sort((a, b) => a.timestamp - b.timestamp);
    marketDataList.sort((a, b) => a.timestamp - b.timestamp);

    for (const order of orders) {
      if (this.calculator.updateStateWithOrder(order)) {
        this.stats.ordersProcessed++;
      }
    }

    for (const trade of trades) {
      if (this.calculator.updateStateWithTrade(trade)) {
        this.stats.tradesProcessed++;
      }
    }

    for (const md of marketDataList) {
      if (this.calculator.updateStateWithMarketData(md)) {
        this.stats.marketDataProcessed++;
      }
    }
  }

  private startCalculationLoop(): void {
    setInterval(() => {
      this.calculateAndPublishIndicators();
    }, 1000);
  }

  private async calculateAndPublishIndicators(): Promise<void> {
    try {
      const timestamp = Date.now();
      const symbols = this.calculator.getSymbols();
      
      const indicators: RiskIndicator[] = [];

      for (const symbol of symbols) {
        const indicator = this.calculator.calculateIndicators(symbol, timestamp);
        indicators.push(indicator);
        this.stats.indicatorsCalculated++;

        await this.publishIndicator(indicator);
        await this.storeIndicator(indicator);
      }

      if (indicators.length > 0) {
        await this.checkAndPublishAlerts(indicators);
      }
    } catch (err) {
      this.stats.errors++;
      console.error('[Calculation] Error calculating indicators:', err);
    }
  }

  private async publishIndicator(indicator: RiskIndicator): Promise<void> {
    try {
      await this.redisClient.publish(CHANNELS['indicators:computed'], indicator);
      
      await this.redisClient.hSet(
        'indicators:latest',
        indicator.symbol,
        indicator
      );
    } catch (err) {
      this.stats.errors++;
      console.error('[Calculation] Error publishing indicator:', err);
    }
  }

  private async storeIndicator(indicator: RiskIndicator): Promise<void> {
    try {
      const timestampKey = `indicators:${indicator.symbol}:${Math.floor(indicator.timestamp / 60000)}`;
      await this.redisClient.lPush(timestampKey, indicator);
      await this.redisClient.expire(timestampKey, 86400 * 7);
    } catch (err) {
      this.stats.errors++;
      console.error('[Calculation] Error storing indicator:', err);
    }
  }

  private async checkAndPublishAlerts(indicators: RiskIndicator[]): Promise<void> {
    const alerts = indicators.filter(ind => 
      ind.warningLevel === 'WARNING' || ind.warningLevel === 'ALERT'
    );

    for (const alert of alerts) {
      try {
        const alertData: AlertData = {
          type: 'RISK_ALERT',
          level: alert.warningLevel as 'WARNING' | 'ALERT',
          symbol: alert.symbol,
          timestamp: alert.timestamp,
          messages: alert.warningMessages,
          indicators: {
            volatilityZScore: alert.volatilityZScore,
            turnoverAnomalyScore: alert.turnoverAnomalyScore,
            liquidityConsumptionCoefficient: alert.liquidityConsumptionCoefficient,
          },
        };

        await this.redisClient.publish(CHANNELS['alerts:triggered'], alertData);

        if (alert.warningLevel === 'ALERT') {
          console.log(`[Calculation] ALERT ${alert.warningLevel} for ${alert.symbol}: ${alert.warningMessages.join(', ')}`);
        }
      } catch (err) {
        this.stats.errors++;
        console.error('[Calculation] Error publishing alert:', err);
      }
    }
  }

  private startStatsLogger(): void {
    setInterval(() => {
      const uptime = Date.now() - this.stats.startTime;
      const totalProcessed = this.stats.ordersProcessed + this.stats.tradesProcessed + this.stats.marketDataProcessed;
      const msgPerSecond = totalProcessed / (uptime / 1000);
      
      console.log(`[Calculation] Stats - Orders: ${this.stats.ordersProcessed}, ` +
        `Trades: ${this.stats.tradesProcessed}, ` +
        `MarketData: ${this.stats.marketDataProcessed}, ` +
        `Indicators: ${this.stats.indicatorsCalculated}, ` +
        `Duplicates: ${this.stats.duplicateMessages}, ` +
        `Errors: ${this.stats.errors}, ` +
        `Rate: ${msgPerSecond.toFixed(2)}/s`);
      
      const symbols = this.calculator.getSymbols();
      if (symbols.length > 0) {
        const sampleSymbol = symbols[0];
        const windowSize = this.calculator.getWindowSize(sampleSymbol);
        const dedupStats = this.calculator.getDedupStats();
        console.log(`[Calculation] Sample ${sampleSymbol} - ` +
          `Prices: ${windowSize.prices}, ` +
          `Trades: ${windowSize.trades}, ` +
          `Orders: ${windowSize.orders}, ` +
          `Dedup Cache: ${dedupStats.total}`);
      }
    }, 10000);
  }

  public async stop(): Promise<void> {
    await this.redisClient.disconnect();
  }
}

if (isMainThread) {
  const engine = new CalculationEngine();
  engine.start().catch((err) => {
    console.error('[Calculation] Failed to start:', err);
    process.exit(1);
  });
}

process.on('SIGINT', async () => {
  console.log('[Calculation] Received SIGINT, shutting down...');
  process.exit(0);
});
