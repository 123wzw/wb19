interface TimedItem {
  timestamp: number;
  id: string;
}

export class DedupSet {
  private items: Set<string>;
  private timestamps: Map<string, number>;
  private maxSize: number;
  private ttlMs: number;

  constructor(maxSize: number = 10000, ttlMs: number = 60000) {
    this.items = new Set();
    this.timestamps = new Map();
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
  }

  public has(id: string): boolean {
    return this.items.has(id);
  }

  public add(id: string, timestamp: number = Date.now()): boolean {
    if (this.items.has(id)) {
      return false;
    }

    if (this.items.size >= this.maxSize) {
      this.evictOld();
    }

    this.items.add(id);
    this.timestamps.set(id, timestamp);
    return true;
  }

  public addBatch(ids: string[], timestamp: number = Date.now()): number {
    let addedCount = 0;
    for (const id of ids) {
      if (this.add(id, timestamp)) {
        addedCount++;
      }
    }
    return addedCount;
  }

  public delete(id: string): boolean {
    this.timestamps.delete(id);
    return this.items.delete(id);
  }

  public size(): number {
    return this.items.size;
  }

  public clear(): void {
    this.items.clear();
    this.timestamps.clear();
  }

  private evictOld(): void {
    const cutoffTime = Date.now() - this.ttlMs;
    const toDelete: string[] = [];

    for (const [id, ts] of this.timestamps) {
      if (ts < cutoffTime) {
        toDelete.push(id);
      }
      if (toDelete.length >= this.maxSize / 10) {
        break;
      }
    }

    for (const id of toDelete) {
      this.items.delete(id);
      this.timestamps.delete(id);
    }

    if (this.items.size >= this.maxSize) {
      const iter = this.items.values();
      for (let i = 0; i < this.maxSize / 4; i++) {
        const result = iter.next();
        if (result.done) break;
        const id = result.value;
        this.items.delete(id);
        this.timestamps.delete(id);
      }
    }
  }
}

export class OrderedTimeWindow<T extends TimedItem> {
  private items: T[] = [];
  private idSet: DedupSet;
  private windowSizeMs: number;
  private maxItems: number;

  constructor(windowSizeMs: number, maxItems: number = 10000) {
    this.windowSizeMs = windowSizeMs;
    this.maxItems = maxItems;
    this.idSet = new DedupSet(maxItems, windowSizeMs * 2);
  }

  public add(item: T): boolean {
    if (this.idSet.has(item.id)) {
      return false;
    }

    this.idSet.add(item.id, item.timestamp);
    this.insertSorted(item);

    if (this.items.length > this.maxItems) {
      this.trimOld();
    }

    return true;
  }

  public addBatch(items: T[]): number {
    let addedCount = 0;
    for (const item of items) {
      if (this.add(item)) {
        addedCount++;
      }
    }
    return addedCount;
  }

  private insertSorted(item: T): void {
    if (this.items.length === 0) {
      this.items.push(item);
      return;
    }

    const lastItem = this.items[this.items.length - 1];
    if (item.timestamp >= lastItem.timestamp) {
      this.items.push(item);
      return;
    }

    const firstItem = this.items[0];
    if (item.timestamp <= firstItem.timestamp) {
      this.items.unshift(item);
      return;
    }

    let left = 0;
    let right = this.items.length - 1;

    while (left < right) {
      const mid = Math.floor((left + right) / 2);
      if (this.items[mid].timestamp < item.timestamp) {
        left = mid + 1;
      } else {
        right = mid;
      }
    }

    this.items.splice(left, 0, item);
  }

  public getWindow(endTime?: number): T[] {
    const end = endTime || Date.now();
    const startTime = end - this.windowSizeMs;

    let startIdx = 0;
    let endIdx = this.items.length;

    let left = 0;
    let right = this.items.length - 1;
    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      if (this.items[mid].timestamp < startTime) {
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }
    startIdx = left;

    left = 0;
    right = this.items.length - 1;
    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      if (this.items[mid].timestamp <= end) {
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }
    endIdx = left;

    return this.items.slice(startIdx, endIdx);
  }

  public getAll(): T[] {
    return [...this.items];
  }

  public first(): T | null {
    return this.items.length > 0 ? this.items[0] : null;
  }

  public last(): T | null {
    return this.items.length > 0 ? this.items[this.items.length - 1] : null;
  }

  public size(): number {
    return this.items.length;
  }

  public trimBefore(cutoffTime: number): number {
    let left = 0;
    let right = this.items.length - 1;
    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      if (this.items[mid].timestamp < cutoffTime) {
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }

    const removedCount = left;
    if (removedCount > 0) {
      const removed = this.items.splice(0, left);
      for (const item of removed) {
        this.idSet.delete(item.id);
      }
    }

    return removedCount;
  }

  private trimOld(): void {
    const oldSize = this.items.length;
    const newSize = Math.floor(this.maxItems * 0.75);
    
    const removeCount = oldSize - newSize;
    if (removeCount > 0) {
      const removed = this.items.splice(0, removeCount);
      for (const item of removed) {
        this.idSet.delete(item.id);
      }
    }
  }

  public clear(): void {
    this.items = [];
    this.idSet.clear();
  }

  public has(id: string): boolean {
    return this.idSet.has(id);
  }

  public getWindowSizeMs(): number {
    return this.windowSizeMs;
  }

  public setWindowSizeMs(windowSizeMs: number): void {
    this.windowSizeMs = windowSizeMs;
    this.trimOld();
  }
}

export class LRUCache<K, V> {
  private cache: Map<K, { value: V; timestamp: number; accessCount: number }>;
  private maxSize: number;
  private ttlMs: number;

  constructor(maxSize: number = 1000, ttlMs: number = 300000) {
    this.cache = new Map();
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
  }

  public get(key: K): V | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;

    if (Date.now() - entry.timestamp > this.ttlMs) {
      this.cache.delete(key);
      return undefined;
    }

    entry.accessCount++;
    this.cache.delete(key);
    this.cache.set(key, entry);

    return entry.value;
  }

  public set(key: K, value: V): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }

    if (this.cache.size >= this.maxSize) {
      this.evictLRU();
    }

    this.cache.set(key, {
      value,
      timestamp: Date.now(),
      accessCount: 0,
    });
  }

  public has(key: K): boolean {
    const entry = this.cache.get(key);
    if (!entry) return false;

    if (Date.now() - entry.timestamp > this.ttlMs) {
      this.cache.delete(key);
      return false;
    }

    return true;
  }

  public delete(key: K): boolean {
    return this.cache.delete(key);
  }

  public clear(): void {
    this.cache.clear();
  }

  public size(): number {
    return this.cache.size;
  }

  private evictLRU(): void {
    const keys = this.cache.keys();
    const firstKey = keys.next().value;
    if (firstKey !== undefined) {
      this.cache.delete(firstKey);
    }
  }

  public cleanupExpired(): number {
    const now = Date.now();
    let deletedCount = 0;

    for (const [key, entry] of this.cache) {
      if (now - entry.timestamp > this.ttlMs) {
        this.cache.delete(key);
        deletedCount++;
      }
    }

    return deletedCount;
  }
}
