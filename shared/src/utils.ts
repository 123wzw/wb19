import * as zlib from 'zlib';

export function generateId(prefix: string = ''): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 10);
  return `${prefix}${timestamp}${random}`;
}

export function calculateMean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, val) => sum + val, 0) / values.length;
}

export function calculateStdDev(values: number[], mean?: number): number {
  if (values.length === 0) return 0;
  const m = mean ?? calculateMean(values);
  const squaredDiffs = values.map(val => Math.pow(val - m, 2));
  return Math.sqrt(calculateMean(squaredDiffs));
}

export function calculateZScore(value: number, mean: number, stdDev: number): number {
  if (stdDev === 0) return 0;
  return (value - mean) / stdDev;
}

export function calculateReturns(prices: number[]): number[] {
  const returns: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1] !== 0) {
      returns.push((prices[i] - prices[i - 1]) / prices[i - 1]);
    }
  }
  return returns;
}

export function calculateVolatility(prices: number[], windowSize: number): number {
  if (prices.length < 2) return 0;
  const recentPrices = prices.slice(-windowSize);
  const returns = calculateReturns(recentPrices);
  if (returns.length === 0) return 0;
  const stdDev = calculateStdDev(returns);
  return stdDev;
}

export function calculateEWMA(values: number[], alpha: number = 0.3): number {
  if (values.length === 0) return 0;
  let ewma = values[0];
  for (let i = 1; i < values.length; i++) {
    ewma = alpha * values[i] + (1 - alpha) * ewma;
  }
  return ewma;
}

export function compressData(data: string): Buffer {
  return zlib.gzipSync(Buffer.from(data));
}

export function decompressData(data: Buffer): string {
  return zlib.gunzipSync(data).toString('utf8');
}

export function formatNumber(num: number, decimals: number = 4): string {
  return num.toFixed(decimals);
}

export function formatTimestamp(ts: number): string {
  return new Date(ts).toISOString();
}

export function getTradingDayStart(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

export function isSameTradingDay(ts1: number, ts2: number): boolean {
  return getTradingDayStart(ts1) === getTradingDayStart(ts2);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}
