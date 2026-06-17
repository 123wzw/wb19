import * as fs from 'fs-extra';
import * as path from 'path';
import { RiskIndicator, AlertData } from 'shared/types';
import { DEFAULT_SERVICE_CONFIG } from 'shared/constants';
import { LRUCache } from 'shared/ordered-window';

const config = DEFAULT_SERVICE_CONFIG.storage;
const DATA_DIR = path.join(process.cwd(), 'data');
const INDICATORS_DIR = path.join(DATA_DIR, 'indicators');
const ALERTS_DIR = path.join(DATA_DIR, 'alerts');
const RAW_DIR = path.join(DATA_DIR, 'raw');

const INDEX_INTERVAL = 100;
const CACHE_MAX_SIZE = 500;
const CACHE_TTL_MS = 60000;

interface IndexEntry {
  timestamp: number;
  offset: number;
  lineIndex: number;
}

interface HourKey {
  dateStr: string;
  hour: number;
}

export class TimeSeriesStore {
  private flushBuffer: Map<string, RiskIndicator[]> = new Map();
  private alertBuffer: AlertData[] = [];
  private lastFlushTime: number = Date.now();
  private queryCache: LRUCache<string, RiskIndicator[]>;
  private lineCounters: Map<string, number> = new Map();

  constructor() {
    this.ensureDirectories();
    this.queryCache = new LRUCache<string, RiskIndicator[]>(CACHE_MAX_SIZE, CACHE_TTL_MS);
    this.startAutoFlush();
    this.startCleanupJob();
    this.startCacheCleanupJob();
  }

  private ensureDirectories(): void {
    fs.ensureDirSync(INDICATORS_DIR);
    fs.ensureDirSync(ALERTS_DIR);
    fs.ensureDirSync(RAW_DIR);
  }

  private startAutoFlush(): void {
    setInterval(() => {
      this.flushBuffers();
    }, config.flushIntervalMs);
  }

  private startCleanupJob(): void {
    setInterval(() => {
      this.cleanupOldData();
    }, 3600000);
  }

  private startCacheCleanupJob(): void {
    setInterval(() => {
      const cleaned = this.queryCache.cleanupExpired();
      if (cleaned > 0) {
        console.log(`[TimeSeriesStore] Cleaned ${cleaned} expired cache entries`);
      }
    }, 300000);
  }

  public async storeIndicator(indicator: RiskIndicator): Promise<void> {
    const symbol = indicator.symbol;
    if (!this.flushBuffer.has(symbol)) {
      this.flushBuffer.set(symbol, []);
    }
    this.flushBuffer.get(symbol)!.push(indicator);

    const cacheKey = this.getCacheKey(symbol, indicator.timestamp - 3600000, indicator.timestamp);
    this.queryCache.delete(cacheKey);

    if (this.flushBuffer.get(symbol)!.length >= 100) {
      await this.flushSymbolBuffer(symbol);
    }
  }

  public async storeAlert(alert: AlertData): Promise<void> {
    this.alertBuffer.push(alert);
    if (this.alertBuffer.length >= 100) {
      await this.flushAlertBuffer();
    }
  }

  private async flushBuffers(): Promise<void> {
    const now = Date.now();
    if (now - this.lastFlushTime < config.flushIntervalMs && 
        Array.from(this.flushBuffer.values()).every(b => b.length < 10)) {
      return;
    }

    try {
      const symbols = Array.from(this.flushBuffer.keys());
      for (const symbol of symbols) {
        await this.flushSymbolBuffer(symbol);
      }
      await this.flushAlertBuffer();
      this.lastFlushTime = now;
    } catch (err) {
      console.error('[TimeSeriesStore] Error flushing buffers:', err);
    }
  }

  private getHourKey(timestamp: number): HourKey {
    const date = new Date(timestamp);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return {
      dateStr: `${year}-${month}-${day}`,
      hour: date.getHours(),
    };
  }

  private getHourFileName(hourKey: HourKey): string {
    return `${hourKey.dateStr}_${String(hourKey.hour).padStart(2, '0')}`;
  }

  private getDataFilePath(symbol: string, hourKey: HourKey): string {
    return path.join(INDICATORS_DIR, symbol, `${this.getHourFileName(hourKey)}.jsonl`);
  }

  private getIndexFilePath(symbol: string, hourKey: HourKey): string {
    return path.join(INDICATORS_DIR, symbol, `${this.getHourFileName(hourKey)}.idx`);
  }

  private async flushSymbolBuffer(symbol: string): Promise<void> {
    const buffer = this.flushBuffer.get(symbol);
    if (!buffer || buffer.length === 0) return;

    const data = [...buffer];
    this.flushBuffer.set(symbol, []);

    try {
      data.sort((a, b) => a.timestamp - b.timestamp);

      const hourGroups = new Map<string, RiskIndicator[]>();
      for (const item of data) {
        const hourKey = this.getHourKey(item.timestamp);
        const key = this.getHourFileName(hourKey);
        if (!hourGroups.has(key)) {
          hourGroups.set(key, []);
        }
        hourGroups.get(key)!.push(item);
      }

      for (const [hourFileName, hourData] of hourGroups) {
        await this.appendHourData(symbol, hourFileName, hourData);
      }
    } catch (err) {
      console.error(`[TimeSeriesStore] Error flushing ${symbol}:`, err);
      this.flushBuffer.get(symbol)!.unshift(...data);
    }
  }

  private async appendHourData(symbol: string, hourFileName: string, data: RiskIndicator[]): Promise<void> {
    const symbolDir = path.join(INDICATORS_DIR, symbol);
    await fs.ensureDir(symbolDir);

    const dataFilePath = path.join(symbolDir, `${hourFileName}.jsonl`);
    const indexFilePath = path.join(symbolDir, `${hourFileName}.idx`);

    let currentOffset: number;
    let currentLineIndex: number;
    let indexEntries: IndexEntry[] = [];

    try {
      const stats = await fs.stat(dataFilePath);
      currentOffset = stats.size;
    } catch {
      currentOffset = 0;
    }

    const lineCounterKey = `${symbol}:${hourFileName}`;
    if (this.lineCounters.has(lineCounterKey)) {
      currentLineIndex = this.lineCounters.get(lineCounterKey)!;
    } else {
      try {
        const existingIndex = await fs.readJSON(indexFilePath);
        if (Array.isArray(existingIndex) && existingIndex.length > 0) {
          const lastEntry = existingIndex[existingIndex.length - 1];
          currentLineIndex = lastEntry.lineIndex + INDEX_INTERVAL;
          indexEntries = existingIndex;
        } else {
          currentLineIndex = 0;
        }
      } catch {
        currentLineIndex = 0;
      }
      this.lineCounters.set(lineCounterKey, currentLineIndex);
    }

    const lines: string[] = [];
    const newIndexEntries: IndexEntry[] = [];

    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      const line = JSON.stringify(item);

      if (currentLineIndex % INDEX_INTERVAL === 0 && lines.length === 0) {
        newIndexEntries.push({
          timestamp: item.timestamp,
          offset: currentOffset,
          lineIndex: currentLineIndex,
        });
      }

      lines.push(line);
      currentOffset += line.length + 1;
      currentLineIndex++;

      if (currentLineIndex % INDEX_INTERVAL === 0) {
        newIndexEntries.push({
          timestamp: item.timestamp,
          offset: currentOffset,
          lineIndex: currentLineIndex,
        });
      }
    }

    if (lines.length > 0) {
      const content = lines.join('\n') + '\n';
      await fs.appendFile(dataFilePath, content);
    }

    if (newIndexEntries.length > 0) {
      const allEntries = [...indexEntries, ...newIndexEntries];
      await fs.writeJSON(indexFilePath, allEntries, { spaces: 0 });
    }

    this.lineCounters.set(lineCounterKey, currentLineIndex);
  }

  private async flushAlertBuffer(): Promise<void> {
    if (this.alertBuffer.length === 0) return;

    const data = [...this.alertBuffer];
    this.alertBuffer = [];

    try {
      const hourKey = this.getHourKey(data[0].timestamp);
      const filePath = path.join(ALERTS_DIR, `${this.getHourFileName(hourKey)}.jsonl`);
      await fs.ensureDir(path.dirname(filePath));

      const lines = data.map(d => JSON.stringify(d)).join('\n') + '\n';
      await fs.appendFile(filePath, lines);
    } catch (err) {
      console.error('[TimeSeriesStore] Error flushing alerts:', err);
      this.alertBuffer.unshift(...data);
    }
  }

  private getCacheKey(symbol: string, startTime: number, endTime: number): string {
    return `${symbol}:${startTime}:${endTime}`;
  }

  private getHourRange(startTime: number, endTime: number): HourKey[] {
    const hours: HourKey[] = [];
    const start = new Date(startTime);
    start.setMinutes(0, 0, 0);
    const end = new Date(endTime);
    end.setMinutes(0, 0, 0);

    const current = new Date(start);
    while (current <= end) {
      const year = current.getFullYear();
      const month = String(current.getMonth() + 1).padStart(2, '0');
      const day = String(current.getDate()).padStart(2, '0');
      hours.push({
        dateStr: `${year}-${month}-${day}`,
        hour: current.getHours(),
      });
      current.setHours(current.getHours() + 1);
    }

    return hours;
  }

  public async getIndicators(
    symbol: string,
    startTime: number,
    endTime: number
  ): Promise<RiskIndicator[]> {
    const cacheKey = this.getCacheKey(symbol, startTime, endTime);
    const cached = this.queryCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const indicators: RiskIndicator[] = [];
    const hourKeys = this.getHourRange(startTime, endTime);

    for (const hourKey of hourKeys) {
      const dataFilePath = this.getDataFilePath(symbol, hourKey);
      const indexFilePath = this.getIndexFilePath(symbol, hourKey);

      if (!await fs.pathExists(dataFilePath)) continue;

      try {
        const hourIndicators = await this.readHourData(
          dataFilePath,
          indexFilePath,
          startTime,
          endTime
        );
        indicators.push(...hourIndicators);
      } catch (err) {
        console.error(`[TimeSeriesStore] Error reading ${dataFilePath}:`, err);
      }
    }

    indicators.sort((a, b) => a.timestamp - b.timestamp);

    this.queryCache.set(cacheKey, indicators);

    return indicators;
  }

  private async readHourData(
    dataFilePath: string,
    indexFilePath: string,
    startTime: number,
    endTime: number
  ): Promise<RiskIndicator[]> {
    let indexEntries: IndexEntry[] = [];

    try {
      indexEntries = await fs.readJSON(indexFilePath);
    } catch {
      indexEntries = [];
    }

    let startOffset = 0;
    let endOffset: number | undefined = undefined;

    if (indexEntries.length > 0) {
      const startIdx = this.binarySearchIndex(indexEntries, startTime);
      if (startIdx > 0) {
        startOffset = indexEntries[startIdx - 1].offset;
      }

      const endIdx = this.binarySearchIndex(indexEntries, endTime);
      if (endIdx < indexEntries.length) {
        endOffset = indexEntries[endIdx].offset;
      }
    }

    let content: string;
    if (endOffset !== undefined) {
      const length = endOffset - startOffset;
      if (length <= 0) return [];
      const buffer = Buffer.alloc(length);
      const fd = await fs.open(dataFilePath, 'r');
      try {
        await fs.read(fd, buffer, 0, length, startOffset);
        content = buffer.toString('utf-8');
      } finally {
        await fs.close(fd);
      }
    } else if (startOffset > 0) {
      const fd = await fs.open(dataFilePath, 'r');
      try {
        const stats = await fs.fstat(fd);
        const length = stats.size - startOffset;
        const buffer = Buffer.alloc(length);
        await fs.read(fd, buffer, 0, length, startOffset);
        content = buffer.toString('utf-8');
      } finally {
        await fs.close(fd);
      }
    } else {
      content = await fs.readFile(dataFilePath, 'utf-8');
    }

    const lines = content.split('\n').filter(line => line.trim());
    const results: RiskIndicator[] = [];

    for (const line of lines) {
      try {
        const indicator = JSON.parse(line) as RiskIndicator;
        if (indicator.timestamp >= startTime && indicator.timestamp <= endTime) {
          results.push(indicator);
        }
      } catch {
        // Skip invalid lines
      }
    }

    return results;
  }

  private binarySearchIndex(entries: IndexEntry[], targetTimestamp: number): number {
    let left = 0;
    let right = entries.length - 1;

    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      if (entries[mid].timestamp < targetTimestamp) {
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }

    return left;
  }

  public async getLatestIndicators(symbols: string[]): Promise<Record<string, RiskIndicator | null>> {
    const result: Record<string, RiskIndicator | null> = {};
    
    for (const symbol of symbols) {
      const buffer = this.flushBuffer.get(symbol);
      if (buffer && buffer.length > 0) {
        result[symbol] = buffer[buffer.length - 1];
        continue;
      }

      const now = Date.now();
      const hourKey = this.getHourKey(now);
      const dataFilePath = this.getDataFilePath(symbol, hourKey);
      
      if (await fs.pathExists(dataFilePath)) {
        try {
          const stats = await fs.stat(dataFilePath);
          const tailSize = Math.min(stats.size, 4096);
          const buffer = Buffer.alloc(tailSize);
          const fd = await fs.open(dataFilePath, 'r');
          try {
            await fs.read(fd, buffer, 0, tailSize, stats.size - tailSize);
            const content = buffer.toString('utf-8');
            const lines = content.split('\n').filter(line => line.trim());
            if (lines.length > 0) {
              result[symbol] = JSON.parse(lines[lines.length - 1]);
            } else {
              result[symbol] = null;
            }
          } finally {
            await fs.close(fd);
          }
        } catch {
          result[symbol] = null;
        }
      } else {
        result[symbol] = null;
      }
    }

    return result;
  }

  public async getAlerts(
    startTime: number,
    endTime: number,
    level?: string,
    symbol?: string
  ): Promise<AlertData[]> {
    const alerts: AlertData[] = [];
    const hourKeys = this.getHourRange(startTime, endTime);

    for (const hourKey of hourKeys) {
      const filePath = path.join(ALERTS_DIR, `${this.getHourFileName(hourKey)}.jsonl`);
      if (!await fs.pathExists(filePath)) continue;

      try {
        const content = await fs.readFile(filePath, 'utf-8');
        const lines = content.split('\n').filter(line => line.trim());

        for (const line of lines) {
          try {
            const alert = JSON.parse(line) as AlertData;
            if (alert.timestamp < startTime || alert.timestamp > endTime) continue;
            if (level && alert.level !== level) continue;
            if (symbol && alert.symbol !== symbol) continue;
            alerts.push(alert);
          } catch {
            // Skip invalid lines
          }
        }
      } catch (err) {
        console.error(`[TimeSeriesStore] Error reading ${filePath}:`, err);
      }
    }

    return alerts.sort((a, b) => b.timestamp - a.timestamp);
  }

  public async getAvailableSymbols(): Promise<string[]> {
    try {
      const dirs = await fs.readdir(INDICATORS_DIR);
      const symbols: string[] = [];
      
      for (const dir of dirs) {
        const stat = await fs.stat(path.join(INDICATORS_DIR, dir));
        if (stat.isDirectory()) {
          symbols.push(dir);
        }
      }
      
      return symbols;
    } catch {
      return [];
    }
  }

  private async cleanupOldData(): Promise<void> {
    const cutoffTime = Date.now() - config.retentionDays * 86400000;

    console.log('[TimeSeriesStore] Starting cleanup of old data...');

    try {
      const symbols = await this.getAvailableSymbols();
      let deletedCount = 0;

      for (const symbol of symbols) {
        const symbolDir = path.join(INDICATORS_DIR, symbol);
        const files = await fs.readdir(symbolDir);

        for (const file of files) {
          const match = file.match(/^(\d{4}-\d{2}-\d{2})_(\d{2})\.(jsonl|idx)$/);
          if (!match) continue;
          
          const [, dateStr, hourStr] = match;
          const fileDate = new Date(`${dateStr}T${hourStr}:00:00`);
          
          if (fileDate.getTime() < cutoffTime) {
            await fs.remove(path.join(symbolDir, file));
            deletedCount++;
          }
        }
      }

      const alertFiles = await fs.readdir(ALERTS_DIR);
      for (const file of alertFiles) {
        const match = file.match(/^(\d{4}-\d{2}-\d{2})_(\d{2})\.jsonl$/);
        if (!match) continue;
        
        const [, dateStr, hourStr] = match;
        const fileDate = new Date(`${dateStr}T${hourStr}:00:00`);
        
        if (fileDate.getTime() < cutoffTime) {
          await fs.remove(path.join(ALERTS_DIR, file));
          deletedCount++;
        }
      }

      console.log(`[TimeSeriesStore] Cleanup complete, deleted ${deletedCount} files`);
    } catch (err) {
      console.error('[TimeSeriesStore] Error during cleanup:', err);
    }
  }

  public getCacheStats(): { size: number } {
    return { size: this.queryCache.size() };
  }

  public async flush(): Promise<void> {
    await this.flushBuffers();
  }
}
