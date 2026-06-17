import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cluster from 'cluster';
import os from 'os';
import { WebSocketServer, WebSocket } from 'ws';
import { DEFAULT_SERVICE_CONFIG, CHANNELS } from 'shared/constants';
import { OrderData, TradeData, MarketData } from 'shared/types';
import { generateId } from 'shared/utils';
import { RedisClient } from 'shared/redis-client';
import { DataValidator } from './validator';
import { StreamWriter } from './stream-writer';
import { RateLimiter } from './rate-limiter';

const config = DEFAULT_SERVICE_CONFIG.ingestion;
const numCPUs = Math.min(os.cpus().length, 4);

class IngestionService {
  private app: express.Application;
  private wsServer: WebSocketServer | null = null;
  private redisClient: RedisClient;
  private validator: DataValidator;
  private streamWriter: StreamWriter;
  private rateLimiter: RateLimiter;
  private httpServer: any;
  private stats: {
    ordersReceived: number;
    tradesReceived: number;
    marketDataReceived: number;
    errors: number;
    startTime: number;
  };

  constructor() {
    this.app = express();
    this.redisClient = RedisClient.getInstance();
    this.validator = new DataValidator();
    this.streamWriter = new StreamWriter(this.redisClient);
    this.rateLimiter = new RateLimiter(config.rateLimitPerSecond);
    this.stats = {
      ordersReceived: 0,
      tradesReceived: 0,
      marketDataReceived: 0,
      errors: 0,
      startTime: Date.now(),
    };
    this.setupMiddleware();
    this.setupRoutes();
    this.startStatsLogger();
  }

  private setupMiddleware(): void {
    this.app.use(helmet());
    this.app.use(cors());
    this.app.use(express.json({ limit: '50mb' }));
    this.app.use(express.urlencoded({ extended: true }));
    
    this.app.use((req: Request, res: Response, next: NextFunction) => {
      const clientId = req.ip || 'unknown';
      if (!this.rateLimiter.check(clientId)) {
        res.status(429).json({ error: 'Rate limit exceeded' });
        return;
      }
      next();
    });
  }

  private setupRoutes(): void {
    this.app.get('/health', (req: Request, res: Response) => {
      res.json({
        status: 'ok',
        uptime: Date.now() - this.stats.startTime,
        stats: {
          ordersReceived: this.stats.ordersReceived,
          tradesReceived: this.stats.tradesReceived,
          marketDataReceived: this.stats.marketDataReceived,
          errors: this.stats.errors,
        },
      });
    });

    this.app.post('/api/v1/order', this.handleOrder.bind(this));
    this.app.post('/api/v1/orders/batch', this.handleOrderBatch.bind(this));
    this.app.post('/api/v1/trade', this.handleTrade.bind(this));
    this.app.post('/api/v1/trades/batch', this.handleTradeBatch.bind(this));
    this.app.post('/api/v1/marketdata', this.handleMarketData.bind(this));
    this.app.post('/api/v1/marketdata/batch', this.handleMarketDataBatch.bind(this));
  }

  private async handleOrder(req: Request, res: Response): Promise<void> {
    try {
      const order = req.body as OrderData;
      if (!this.validator.validateOrder(order)) {
        this.stats.errors++;
        res.status(400).json({ error: 'Invalid order data', details: this.validator.getLastErrors() });
        return;
      }

      order.orderId = order.orderId || generateId('ORD_');
      order.timestamp = order.timestamp || Date.now();

      await this.streamWriter.writeOrder(order);
      this.stats.ordersReceived++;

      res.json({ success: true, orderId: order.orderId, receivedAt: Date.now() });
    } catch (err) {
      this.stats.errors++;
      console.error('[Ingestion] Order error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  private async handleOrderBatch(req: Request, res: Response): Promise<void> {
    try {
      const orders = req.body as OrderData[];
      if (!Array.isArray(orders)) {
        res.status(400).json({ error: 'Expected array of orders' });
        return;
      }

      const validOrders: OrderData[] = [];
      const errors: string[] = [];

      for (let i = 0; i < orders.length; i++) {
        const order = orders[i];
        if (!this.validator.validateOrder(order)) {
          errors.push(`Order[${i}]: ${this.validator.getLastErrors().join(', ')}`);
          continue;
        }
        order.orderId = order.orderId || generateId('ORD_');
        order.timestamp = order.timestamp || Date.now();
        validOrders.push(order);
      }

      if (validOrders.length > 0) {
        await this.streamWriter.writeOrders(validOrders);
        this.stats.ordersReceived += validOrders.length;
      }

      res.json({
        success: true,
        received: validOrders.length,
        failed: errors.length,
        errors: errors.length > 0 ? errors : undefined,
        receivedAt: Date.now(),
      });
    } catch (err) {
      this.stats.errors++;
      console.error('[Ingestion] Batch order error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  private async handleTrade(req: Request, res: Response): Promise<void> {
    try {
      const trade = req.body as TradeData;
      if (!this.validator.validateTrade(trade)) {
        this.stats.errors++;
        res.status(400).json({ error: 'Invalid trade data', details: this.validator.getLastErrors() });
        return;
      }

      trade.tradeId = trade.tradeId || generateId('TRD_');
      trade.timestamp = trade.timestamp || Date.now();

      await this.streamWriter.writeTrade(trade);
      this.stats.tradesReceived++;

      res.json({ success: true, tradeId: trade.tradeId, receivedAt: Date.now() });
    } catch (err) {
      this.stats.errors++;
      console.error('[Ingestion] Trade error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  private async handleTradeBatch(req: Request, res: Response): Promise<void> {
    try {
      const trades = req.body as TradeData[];
      if (!Array.isArray(trades)) {
        res.status(400).json({ error: 'Expected array of trades' });
        return;
      }

      const validTrades: TradeData[] = [];
      const errors: string[] = [];

      for (let i = 0; i < trades.length; i++) {
        const trade = trades[i];
        if (!this.validator.validateTrade(trade)) {
          errors.push(`Trade[${i}]: ${this.validator.getLastErrors().join(', ')}`);
          continue;
        }
        trade.tradeId = trade.tradeId || generateId('TRD_');
        trade.timestamp = trade.timestamp || Date.now();
        validTrades.push(trade);
      }

      if (validTrades.length > 0) {
        await this.streamWriter.writeTrades(validTrades);
        this.stats.tradesReceived += validTrades.length;
      }

      res.json({
        success: true,
        received: validTrades.length,
        failed: errors.length,
        errors: errors.length > 0 ? errors : undefined,
        receivedAt: Date.now(),
      });
    } catch (err) {
      this.stats.errors++;
      console.error('[Ingestion] Batch trade error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  private async handleMarketData(req: Request, res: Response): Promise<void> {
    try {
      const marketData = req.body as MarketData;
      if (!this.validator.validateMarketData(marketData)) {
        this.stats.errors++;
        res.status(400).json({ error: 'Invalid market data', details: this.validator.getLastErrors() });
        return;
      }

      marketData.timestamp = marketData.timestamp || Date.now();

      await this.streamWriter.writeMarketData(marketData);
      this.stats.marketDataReceived++;

      res.json({ success: true, symbol: marketData.symbol, receivedAt: Date.now() });
    } catch (err) {
      this.stats.errors++;
      console.error('[Ingestion] Market data error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  private async handleMarketDataBatch(req: Request, res: Response): Promise<void> {
    try {
      const marketDataList = req.body as MarketData[];
      if (!Array.isArray(marketDataList)) {
        res.status(400).json({ error: 'Expected array of market data' });
        return;
      }

      const validData: MarketData[] = [];
      const errors: string[] = [];

      for (let i = 0; i < marketDataList.length; i++) {
        const md = marketDataList[i];
        if (!this.validator.validateMarketData(md)) {
          errors.push(`MarketData[${i}]: ${this.validator.getLastErrors().join(', ')}`);
          continue;
        }
        md.timestamp = md.timestamp || Date.now();
        validData.push(md);
      }

      if (validData.length > 0) {
        await this.streamWriter.writeMarketDataList(validData);
        this.stats.marketDataReceived += validData.length;
      }

      res.json({
        success: true,
        received: validData.length,
        failed: errors.length,
        errors: errors.length > 0 ? errors : undefined,
        receivedAt: Date.now(),
      });
    } catch (err) {
      this.stats.errors++;
      console.error('[Ingestion] Batch market data error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }

  private startWebSocketServer(): void {
    this.wsServer = new WebSocketServer({ port: config.wsPort });
    
    console.log(`[Ingestion] WebSocket server started on port ${config.wsPort}`);

    this.wsServer.on('connection', (ws: WebSocket, req) => {
      const clientId = req.socket.remoteAddress || 'unknown';
      console.log(`[Ingestion] WebSocket client connected: ${clientId}`);

      ws.on('message', async (data: string) => {
        try {
          if (!this.rateLimiter.check(clientId)) {
            ws.send(JSON.stringify({ error: 'Rate limit exceeded' }));
            return;
          }

          const message = JSON.parse(data);
          await this.handleWebSocketMessage(message, ws);
        } catch (err) {
          this.stats.errors++;
          console.error('[Ingestion] WebSocket message error:', err);
          ws.send(JSON.stringify({ error: 'Invalid message format' }));
        }
      });

      ws.on('close', () => {
        console.log(`[Ingestion] WebSocket client disconnected: ${clientId}`);
      });

      ws.on('error', (err) => {
        console.error('[Ingestion] WebSocket error:', err);
      });
    });
  }

  private async handleWebSocketMessage(message: any, ws: WebSocket): Promise<void> {
    const { type, data } = message;

    switch (type) {
      case 'order':
        if (this.validator.validateOrder(data)) {
          data.orderId = data.orderId || generateId('ORD_');
          data.timestamp = data.timestamp || Date.now();
          await this.streamWriter.writeOrder(data);
          this.stats.ordersReceived++;
          ws.send(JSON.stringify({ type: 'ack', orderId: data.orderId, receivedAt: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'error', details: this.validator.getLastErrors() }));
        }
        break;

      case 'orders':
        if (Array.isArray(data)) {
          const validOrders: OrderData[] = [];
          for (const order of data) {
            if (this.validator.validateOrder(order)) {
              order.orderId = order.orderId || generateId('ORD_');
              order.timestamp = order.timestamp || Date.now();
              validOrders.push(order);
            }
          }
          if (validOrders.length > 0) {
            await this.streamWriter.writeOrders(validOrders);
            this.stats.ordersReceived += validOrders.length;
          }
          ws.send(JSON.stringify({ type: 'ack', received: validOrders.length, receivedAt: Date.now() }));
        }
        break;

      case 'trade':
        if (this.validator.validateTrade(data)) {
          data.tradeId = data.tradeId || generateId('TRD_');
          data.timestamp = data.timestamp || Date.now();
          await this.streamWriter.writeTrade(data);
          this.stats.tradesReceived++;
          ws.send(JSON.stringify({ type: 'ack', tradeId: data.tradeId, receivedAt: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'error', details: this.validator.getLastErrors() }));
        }
        break;

      case 'trades':
        if (Array.isArray(data)) {
          const validTrades: TradeData[] = [];
          for (const trade of data) {
            if (this.validator.validateTrade(trade)) {
              trade.tradeId = trade.tradeId || generateId('TRD_');
              trade.timestamp = trade.timestamp || Date.now();
              validTrades.push(trade);
            }
          }
          if (validTrades.length > 0) {
            await this.streamWriter.writeTrades(validTrades);
            this.stats.tradesReceived += validTrades.length;
          }
          ws.send(JSON.stringify({ type: 'ack', received: validTrades.length, receivedAt: Date.now() }));
        }
        break;

      case 'marketdata':
        if (this.validator.validateMarketData(data)) {
          data.timestamp = data.timestamp || Date.now();
          await this.streamWriter.writeMarketData(data);
          this.stats.marketDataReceived++;
          ws.send(JSON.stringify({ type: 'ack', symbol: data.symbol, receivedAt: Date.now() }));
        } else {
          ws.send(JSON.stringify({ type: 'error', details: this.validator.getLastErrors() }));
        }
        break;

      case 'ping':
        ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        break;

      default:
        ws.send(JSON.stringify({ type: 'error', message: 'Unknown message type' }));
    }
  }

  private startStatsLogger(): void {
    setInterval(() => {
      const uptime = Date.now() - this.stats.startTime;
      const totalMessages = this.stats.ordersReceived + this.stats.tradesReceived + this.stats.marketDataReceived;
      const msgPerSecond = totalMessages / (uptime / 1000);
      
      console.log(`[Ingestion] Stats - Orders: ${this.stats.ordersReceived}, ` +
        `Trades: ${this.stats.tradesReceived}, ` +
        `MarketData: ${this.stats.marketDataReceived}, ` +
        `Errors: ${this.stats.errors}, ` +
        `Rate: ${msgPerSecond.toFixed(2)}/s`);
    }, 10000);
  }

  public async start(): Promise<void> {
    await this.redisClient.connect();

    this.httpServer = this.app.listen(config.httpPort, () => {
      console.log(`[Ingestion] HTTP server started on port ${config.httpPort}`);
    });

    this.startWebSocketServer();
  }

  public async stop(): Promise<void> {
    if (this.wsServer) {
      this.wsServer.close();
    }
    if (this.httpServer) {
      this.httpServer.close();
    }
    await this.redisClient.disconnect();
  }
}

if (cluster.isPrimary) {
  console.log(`[Ingestion] Primary ${process.pid} is running`);
  
  for (let i = 0; i < numCPUs; i++) {
    cluster.fork();
  }

  cluster.on('exit', (worker, code, signal) => {
    console.log(`[Ingestion] Worker ${worker.process.pid} died. Restarting...`);
    cluster.fork();
  });
} else {
  const service = new IngestionService();
  service.start().catch((err) => {
    console.error('[Ingestion] Failed to start:', err);
    process.exit(1);
  });
}
