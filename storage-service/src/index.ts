import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { WebSocketServer, WebSocket } from 'ws';
import { DEFAULT_SERVICE_CONFIG, CHANNELS, SYMBOLS } from 'shared/constants';
import { RiskIndicator, AlertData } from 'shared/types';
import { RedisClient } from 'shared/redis-client';
import { TimeSeriesStore } from './timeseries-store';

const HTTP_PORT = 3003;
const WS_PORT = 3004;

class StorageService {
  private app: express.Application;
  private redisClient: RedisClient;
  private store: TimeSeriesStore;
  private wsServer: WebSocketServer | null = null;
  private httpServer: any;
  private connectedClients: Set<WebSocket> = new Set();
  private stats: {
    indicatorsStored: number;
    alertsStored: number;
    queriesServed: number;
    errors: number;
    startTime: number;
  };

  constructor() {
    this.app = express();
    this.redisClient = RedisClient.getInstance();
    this.store = new TimeSeriesStore();
    this.stats = {
      indicatorsStored: 0,
      alertsStored: 0,
      queriesServed: 0,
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
    this.app.use(express.json({ limit: '10mb' }));
    this.app.use(express.urlencoded({ extended: true }));
  }

  private setupRoutes(): void {
    this.app.get('/health', (req: Request, res: Response) => {
      res.json({
        status: 'ok',
        uptime: Date.now() - this.stats.startTime,
        stats: {
          indicatorsStored: this.stats.indicatorsStored,
          alertsStored: this.stats.alertsStored,
          queriesServed: this.stats.queriesServed,
          errors: this.stats.errors,
        },
      });
    });

    this.app.get('/api/v1/indicators/latest', async (req: Request, res: Response) => {
      try {
        const symbolsParam = req.query.symbols as string;
        const symbols = symbolsParam ? symbolsParam.split(',') : SYMBOLS;
        const result = await this.store.getLatestIndicators(symbols);
        this.stats.queriesServed++;
        res.json(result);
      } catch (err) {
        this.stats.errors++;
        res.status(500).json({ error: 'Failed to fetch latest indicators' });
      }
    });

    this.app.get('/api/v1/indicators/:symbol', async (req: Request, res: Response) => {
      try {
        const { symbol } = req.params;
        const startTime = parseInt(req.query.startTime as string) || Date.now() - 3600000;
        const endTime = parseInt(req.query.endTime as string) || Date.now();

        const indicators = await this.store.getIndicators(symbol, startTime, endTime);
        this.stats.queriesServed++;
        res.json({ symbol, startTime, endTime, count: indicators.length, data: indicators });
      } catch (err) {
        this.stats.errors++;
        res.status(500).json({ error: 'Failed to fetch indicators' });
      }
    });

    this.app.get('/api/v1/alerts', async (req: Request, res: Response) => {
      try {
        const startTime = parseInt(req.query.startTime as string) || Date.now() - 86400000;
        const endTime = parseInt(req.query.endTime as string) || Date.now();
        const level = req.query.level as string;
        const symbol = req.query.symbol as string;

        const alerts = await this.store.getAlerts(startTime, endTime, level, symbol);
        this.stats.queriesServed++;
        res.json({ startTime, endTime, count: alerts.length, data: alerts });
      } catch (err) {
        this.stats.errors++;
        res.status(500).json({ error: 'Failed to fetch alerts' });
      }
    });

    this.app.get('/api/v1/symbols', async (req: Request, res: Response) => {
      try {
        const symbols = await this.store.getAvailableSymbols();
        this.stats.queriesServed++;
        res.json({ symbols, supportedSymbols: SYMBOLS });
      } catch (err) {
        this.stats.errors++;
        res.status(500).json({ error: 'Failed to fetch symbols' });
      }
    });

    this.app.get('/api/v1/indicators/redis/latest', async (req: Request, res: Response) => {
      try {
        const symbolsParam = req.query.symbols as string;
        const symbols = symbolsParam ? symbolsParam.split(',') : SYMBOLS;
        const result: Record<string, RiskIndicator | null> = {};

        for (const symbol of symbols) {
          const indicator = await this.redisClient.hGet<RiskIndicator>('indicators:latest', symbol);
          result[symbol] = indicator;
        }

        this.stats.queriesServed++;
        res.json(result);
      } catch (err) {
        this.stats.errors++;
        res.status(500).json({ error: 'Failed to fetch indicators from Redis' });
      }
    });
  }

  private async subscribeToRedisChannels(): Promise<void> {
    await this.redisClient.subscribe(CHANNELS['indicators:computed'], async (message) => {
      try {
        const indicator = JSON.parse(message) as RiskIndicator;
        await this.store.storeIndicator(indicator);
        this.stats.indicatorsStored++;
        this.broadcastToClients({ type: 'indicator', data: indicator });
      } catch (err) {
        this.stats.errors++;
        console.error('[Storage] Error processing indicator:', err);
      }
    });

    await this.redisClient.subscribe(CHANNELS['alerts:triggered'], async (message) => {
      try {
        const alert = JSON.parse(message) as AlertData;
        await this.store.storeAlert(alert);
        this.stats.alertsStored++;
        this.broadcastToClients({ type: 'alert', data: alert });
      } catch (err) {
        this.stats.errors++;
        console.error('[Storage] Error processing alert:', err);
      }
    });
  }

  private startWebSocketServer(): void {
    this.wsServer = new WebSocketServer({ port: WS_PORT });
    
    console.log(`[Storage] WebSocket server started on port ${WS_PORT}`);

    this.wsServer.on('connection', (ws: WebSocket) => {
      this.connectedClients.add(ws);
      console.log(`[Storage] Dashboard client connected. Total: ${this.connectedClients.size}`);

      ws.on('message', (data: string) => {
        try {
          const message = JSON.parse(data);
          this.handleClientMessage(ws, message);
        } catch (err) {
          console.error('[Storage] WebSocket message error:', err);
        }
      });

      ws.on('close', () => {
        this.connectedClients.delete(ws);
        console.log(`[Storage] Dashboard client disconnected. Total: ${this.connectedClients.size}`);
      });

      ws.on('error', (err) => {
        console.error('[Storage] WebSocket error:', err);
        this.connectedClients.delete(ws);
      });
    });
  }

  private handleClientMessage(ws: WebSocket, message: any): void {
    const { type } = message;

    switch (type) {
      case 'ping':
        ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        break;
      case 'subscribe':
        ws.send(JSON.stringify({ type: 'subscribed', timestamp: Date.now() }));
        break;
      default:
        ws.send(JSON.stringify({ type: 'error', message: 'Unknown message type' }));
    }
  }

  private broadcastToClients(message: any): void {
    const messageStr = JSON.stringify(message);
    for (const client of this.connectedClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(messageStr);
      }
    }
  }

  private startStatsLogger(): void {
    setInterval(() => {
      const uptime = Date.now() - this.stats.startTime;
      const totalOps = this.stats.indicatorsStored + this.stats.alertsStored + this.stats.queriesServed;
      const opsPerSecond = totalOps / (uptime / 1000);
      
      console.log(`[Storage] Stats - Indicators: ${this.stats.indicatorsStored}, ` +
        `Alerts: ${this.stats.alertsStored}, ` +
        `Queries: ${this.stats.queriesServed}, ` +
        `Errors: ${this.stats.errors}, ` +
        `Connected Clients: ${this.connectedClients.size}, ` +
        `Rate: ${opsPerSecond.toFixed(2)}/s`);
    }, 10000);
  }

  public async start(): Promise<void> {
    await this.redisClient.connect();
    await this.subscribeToRedisChannels();

    this.httpServer = this.app.listen(HTTP_PORT, () => {
      console.log(`[Storage] HTTP server started on port ${HTTP_PORT}`);
    });

    this.startWebSocketServer();
  }

  public async stop(): Promise<void> {
    if (this.wsServer) {
      for (const client of this.connectedClients) {
        client.close();
      }
      this.wsServer.close();
    }
    if (this.httpServer) {
      this.httpServer.close();
    }
    await this.store.flush();
    await this.redisClient.disconnect();
  }
}

const service = new StorageService();
service.start().catch((err) => {
  console.error('[Storage] Failed to start:', err);
  process.exit(1);
});
