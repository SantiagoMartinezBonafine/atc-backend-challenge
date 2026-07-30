interface L1Entry<T> {
  value: T;
  storedAt: number;
  softExpiresAt: number;
  hardExpiresAt: number;
}

export interface L1ReadResult<T> {
  value: T;
  isStale: boolean;
  storedAt: number;
}

export class EntityL1Cache<T> {
  private readonly map = new Map<string, L1Entry<T>>();
  private hits = 0;
  private misses = 0;

  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(maxEntries: number, now: () => number = Date.now) {
    this.maxEntries = maxEntries;
    this.now = now;
  }

  get(key: string): L1ReadResult<T> | null {
    const entry = this.map.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    const t = this.now();
    if (t > entry.hardExpiresAt) {
      this.map.delete(key);
      this.misses++;
      return null;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    this.hits++;
    return {
      value: entry.value,
      isStale: t > entry.softExpiresAt,
      storedAt: entry.storedAt,
    };
  }

  set(key: string, value: T, softTtlMs: number, hardTtlMs: number): void {
    const t = this.now();
    this.map.delete(key);
    this.map.set(key, {
      value,
      storedAt: t,
      softExpiresAt: t + softTtlMs,
      hardExpiresAt: t + hardTtlMs,
    });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  deleteMany(keys: string[]): void {
    for (const key of keys) this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      entries: this.map.size,
      hits: this.hits,
      misses: this.misses,
      hitRate: total === 0 ? 0 : this.hits / total,
    };
  }
}
