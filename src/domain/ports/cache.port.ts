export const CACHE_PORT = 'CACHE_PORT';

export interface CacheEnvelope<T> {
  value: T;
  storedAt: number;
  softExpiresAt: number;
}

export interface CacheReadResult<T> {
  value: T;
  isStale: boolean;
  mustRevalidate: boolean;
  storedAt: number;
}

export interface CachePort {
  get<T>(key: string): Promise<CacheReadResult<T> | null>;
  getMany<T>(keys: string[]): Promise<(CacheReadResult<T> | null)[]>;
  set<T>(
    key: string,
    value: T,
    softTtlMs: number,
    hardTtlMs: number,
  ): Promise<void>;
  del(keys: string[]): Promise<void>;
  expire(keys: string[]): Promise<void>;
  indexAdd(indexKey: string, members: string[], ttlMs: number): Promise<void>;
  indexMembers(indexKey: string): Promise<string[]>;
  isHealthy(): boolean;
}
