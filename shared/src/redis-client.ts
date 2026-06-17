import { createClient, RedisClientType } from 'redis';
import { RedisConfig } from './types';
import { DEFAULT_SERVICE_CONFIG } from './constants';

export class RedisClient {
  private static instance: RedisClient;
  private client: RedisClientType;
  private isConnected: boolean = false;

  private constructor(config?: RedisConfig) {
    const redisConfig = config || DEFAULT_SERVICE_CONFIG.redis;
    this.client = createClient({
      socket: {
        host: redisConfig.host,
        port: redisConfig.port,
      },
      password: redisConfig.password,
      database: redisConfig.db,
    });

    this.client.on('error', (err: Error) => {
      console.error('[Redis] Error:', err);
      this.isConnected = false;
    });

    this.client.on('connect', () => {
      console.log('[Redis] Connected');
      this.isConnected = true;
    });

    this.client.on('reconnecting', () => {
      console.log('[Redis] Reconnecting...');
    });
  }

  public static getInstance(config?: RedisConfig): RedisClient {
    if (!RedisClient.instance) {
      RedisClient.instance = new RedisClient(config);
    }
    return RedisClient.instance;
  }

  public async connect(): Promise<void> {
    if (!this.isConnected) {
      await this.client.connect();
    }
  }

  public async disconnect(): Promise<void> {
    if (this.isConnected) {
      await this.client.quit();
      this.isConnected = false;
    }
  }

  public getClient(): RedisClientType {
    return this.client;
  }

  public async publish(channel: string, message: any): Promise<number> {
    const messageStr = typeof message === 'string' ? message : JSON.stringify(message);
    return this.client.publish(channel, messageStr);
  }

  public async subscribe(channel: string, callback: (message: string) => void): Promise<void> {
    const subscriber = this.client.duplicate();
    await subscriber.connect();
    await subscriber.subscribe(channel, callback);
  }

  public async xAdd(stream: string, message: Record<string, any>): Promise<string> {
    const formattedMessage: Record<string, string> = {};
    for (const [key, value] of Object.entries(message)) {
      formattedMessage[key] = typeof value === 'string' ? value : JSON.stringify(value);
    }
    return this.client.xAdd(stream, '*', formattedMessage);
  }

  public async xRead(stream: string, count: number = 10): Promise<any> {
    return this.client.xRead({
      key: stream,
      id: '0-0',
    }, {
      COUNT: count,
      BLOCK: 0,
    });
  }

  public async set(key: string, value: any, ttl?: number): Promise<void> {
    const valueStr = typeof value === 'string' ? value : JSON.stringify(value);
    if (ttl) {
      await this.client.set(key, valueStr, { EX: ttl });
    } else {
      await this.client.set(key, valueStr);
    }
  }

  public async get<T = any>(key: string): Promise<T | null> {
    const value = await this.client.get(key);
    if (!value) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return value as unknown as T;
    }
  }

  public async hSet(key: string, field: string, value: any): Promise<number> {
    const valueStr = typeof value === 'string' ? value : JSON.stringify(value);
    return this.client.hSet(key, field, valueStr);
  }

  public async hGet<T = any>(key: string, field: string): Promise<T | null> {
    const value = await this.client.hGet(key, field);
    if (!value) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return value as unknown as T;
    }
  }

  public async hGetAll<T = any>(key: string): Promise<Record<string, T>> {
    const result = await this.client.hGetAll(key);
    const parsed: Record<string, T> = {};
    for (const [field, value] of Object.entries(result)) {
      try {
        parsed[field] = JSON.parse(value as string) as T;
      } catch {
        parsed[field] = value as unknown as T;
      }
    }
    return parsed;
  }

  public async lPush(key: string, ...values: any[]): Promise<number> {
    const valueStrs = values.map(v => typeof v === 'string' ? v : JSON.stringify(v));
    return this.client.lPush(key, valueStrs);
  }

  public async lRange<T = any>(key: string, start: number, stop: number): Promise<T[]> {
    const values = await this.client.lRange(key, start, stop);
    return values.map(v => {
      try {
        return JSON.parse(v) as T;
      } catch {
        return v as unknown as T;
      }
    });
  }

  public async rPop<T = any>(key: string): Promise<T | null> {
    const value = await this.client.rPop(key);
    if (!value) return null;
    try {
      return JSON.parse(value) as T;
    } catch {
      return value as unknown as T;
    }
  }

  public async incr(key: string): Promise<number> {
    return this.client.incr(key);
  }

  public async decr(key: string): Promise<number> {
    return this.client.decr(key);
  }

  public async del(key: string): Promise<number> {
    return this.client.del(key);
  }

  public async exists(key: string): Promise<boolean> {
    const result = await this.client.exists(key);
    return result === 1;
  }

  public async expire(key: string, seconds: number): Promise<boolean> {
    const result = await this.client.expire(key, seconds);
    return result;
  }

  public async zAdd(key: string, score: number, member: string): Promise<number> {
    return this.client.zAdd(key, { score, value: member });
  }

  public async zRange(key: string, start: number, stop: number): Promise<string[]> {
    return this.client.zRange(key, start, stop);
  }

  public async zRevRangeWithScores(key: string, start: number, stop: number): Promise<{ value: string; score: number }[]> {
    return this.client.zRangeWithScores(key, start, stop, { REV: true });
  }
}
