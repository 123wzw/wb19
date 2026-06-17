export class RateLimiter {
  private maxRequestsPerSecond: number;
  private clientTimestamps: Map<string, number[]>;
  private windowMs: number = 1000;

  constructor(maxRequestsPerSecond: number) {
    this.maxRequestsPerSecond = maxRequestsPerSecond;
    this.clientTimestamps = new Map();
  }

  public check(clientId: string): boolean {
    const now = Date.now();
    const windowStart = now - this.windowMs;

    let timestamps = this.clientTimestamps.get(clientId);
    if (!timestamps) {
      timestamps = [];
      this.clientTimestamps.set(clientId, timestamps);
    }

    const filteredTimestamps = timestamps.filter(ts => ts > windowStart);
    this.clientTimestamps.set(clientId, filteredTimestamps);

    if (filteredTimestamps.length < this.maxRequestsPerSecond) {
      filteredTimestamps.push(now);
      return true;
    }

    return false;
  }

  public getClientCount(clientId: string): number {
    const timestamps = this.clientTimestamps.get(clientId);
    return timestamps ? timestamps.length : 0;
  }

  public resetClient(clientId: string): void {
    this.clientTimestamps.delete(clientId);
  }

  public cleanup(): void {
    const now = Date.now();
    const windowStart = now - this.windowMs;

    for (const [clientId, timestamps] of this.clientTimestamps.entries()) {
      const filteredTimestamps = timestamps.filter(ts => ts > windowStart);
      if (filteredTimestamps.length === 0) {
        this.clientTimestamps.delete(clientId);
      } else {
        this.clientTimestamps.set(clientId, filteredTimestamps);
      }
    }
  }
}
