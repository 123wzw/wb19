import { OrderData, TradeData, MarketData } from 'shared/types';
import { CHANNELS } from 'shared/constants';
import { RedisClient } from 'shared/redis-client';

export class StreamWriter {
  private redisClient: RedisClient;
  private orderBuffer: OrderData[] = [];
  private tradeBuffer: TradeData[] = [];
  private marketDataBuffer: MarketData[] = [];
  private flushInterval: number = 10;
  private maxBufferSize: number = 1000;

  constructor(redisClient: RedisClient) {
    this.redisClient = redisClient;
    this.startAutoFlush();
  }

  private startAutoFlush(): void {
    setInterval(() => {
      this.flushAll();
    }, this.flushInterval);
  }

  private async flushAll(): Promise<void> {
    await Promise.all([
      this.flushOrders(),
      this.flushTrades(),
      this.flushMarketData(),
    ]);
  }

  public async writeOrder(order: OrderData): Promise<void> {
    this.orderBuffer.push(order);
    if (this.orderBuffer.length >= this.maxBufferSize) {
      await this.flushOrders();
    }
  }

  public async writeOrders(orders: OrderData[]): Promise<void> {
    this.orderBuffer.push(...orders);
    if (this.orderBuffer.length >= this.maxBufferSize) {
      await this.flushOrders();
    }
  }

  public async writeTrade(trade: TradeData): Promise<void> {
    this.tradeBuffer.push(trade);
    if (this.tradeBuffer.length >= this.maxBufferSize) {
      await this.flushTrades();
    }
  }

  public async writeTrades(trades: TradeData[]): Promise<void> {
    this.tradeBuffer.push(...trades);
    if (this.tradeBuffer.length >= this.maxBufferSize) {
      await this.flushTrades();
    }
  }

  public async writeMarketData(md: MarketData): Promise<void> {
    this.marketDataBuffer.push(md);
    if (this.marketDataBuffer.length >= this.maxBufferSize) {
      await this.flushMarketData();
    }
  }

  public async writeMarketDataList(mdList: MarketData[]): Promise<void> {
    this.marketDataBuffer.push(...mdList);
    if (this.marketDataBuffer.length >= this.maxBufferSize) {
      await this.flushMarketData();
    }
  }

  private async flushOrders(): Promise<void> {
    if (this.orderBuffer.length === 0) return;

    const orders = [...this.orderBuffer];
    this.orderBuffer = [];

    try {
      const client = this.redisClient.getClient();
      const multi = client.multi();

      for (const order of orders) {
        multi.xAdd(CHANNELS['orders:raw'], '*', {
          data: JSON.stringify(order),
        });
      }

      for (const order of orders) {
        multi.publish(CHANNELS['orders:raw'], JSON.stringify(order));
      }

      await multi.exec();
    } catch (err) {
      console.error('[StreamWriter] Error flushing orders:', err);
      this.orderBuffer.unshift(...orders);
    }
  }

  private async flushTrades(): Promise<void> {
    if (this.tradeBuffer.length === 0) return;

    const trades = [...this.tradeBuffer];
    this.tradeBuffer = [];

    try {
      const client = this.redisClient.getClient();
      const multi = client.multi();

      for (const trade of trades) {
        multi.xAdd(CHANNELS['trades:raw'], '*', {
          data: JSON.stringify(trade),
        });
      }

      for (const trade of trades) {
        multi.publish(CHANNELS['trades:raw'], JSON.stringify(trade));
      }

      await multi.exec();
    } catch (err) {
      console.error('[StreamWriter] Error flushing trades:', err);
      this.tradeBuffer.unshift(...trades);
    }
  }

  private async flushMarketData(): Promise<void> {
    if (this.marketDataBuffer.length === 0) return;

    const mdList = [...this.marketDataBuffer];
    this.marketDataBuffer = [];

    try {
      const client = this.redisClient.getClient();
      const multi = client.multi();

      for (const md of mdList) {
        multi.xAdd(CHANNELS['marketdata:raw'], '*', {
          data: JSON.stringify(md),
        });
      }

      for (const md of mdList) {
        multi.publish(CHANNELS['marketdata:raw'], JSON.stringify(md));
      }

      await multi.exec();
    } catch (err) {
      console.error('[StreamWriter] Error flushing market data:', err);
      this.marketDataBuffer.unshift(...mdList);
    }
  }

  public async flush(): Promise<void> {
    await this.flushAll();
  }
}
