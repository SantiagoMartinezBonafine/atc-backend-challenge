import { Injectable } from '@nestjs/common';

import {
  CachePort,
  CacheReadResult,
} from '../../domain/ports/cache.port';

interface Entry {
  value: unknown;
  storedAt: number;
  softExpiresAt: number;
  hardExpiresAt: number;
  mustRevalidate: boolean;
}

@Injectable()
export class InMemoryCacheAdapter implements CachePort {
  private readonly store = new Map<string, Entry>();
  private readonly indexes = new Map<
    string,
    { members: Set<string>; expiresAt: number }
  >();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 50000,
  ) {}

  async get<T>(key: string): Promise<CacheReadResult<T> | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    const t = this.now();
    if (t > entry.hardExpiresAt) {
      this.store.delete(key);
      return null;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return {
      value: entry.value as T,
      isStale: t > entry.softExpiresAt,
      mustRevalidate: entry.mustRevalidate,
      storedAt: entry.storedAt,
    };
  }

  async getMany<T>(keys: string[]): Promise<(CacheReadResult<T> | null)[]> {
    return Promise.all(keys.map((key) => this.get<T>(key)));
  }

  async set<T>(
    key: string,
    value: T,
    softTtlMs: number,
    hardTtlMs: number,
  ): Promise<void> {
    const t = this.now();
    this.store.delete(key);
    this.store.set(key, {
      value,
      storedAt: t,
      softExpiresAt: t + softTtlMs,
      hardExpiresAt: t + hardTtlMs,
      mustRevalidate: false,
    });
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next();
      if (oldest.done) break;
      this.store.delete(oldest.value);
    }
  }

  async del(keys: string[]): Promise<void> {
    for (const key of keys) this.store.delete(key);
  }

  async expire(keys: string[]): Promise<void> {
    for (const key of keys) {
      const entry = this.store.get(key);
      if (entry) {
        entry.softExpiresAt = 0;
        entry.mustRevalidate = true;
      }
    }
  }

  async indexAdd(
    indexKey: string,
    members: string[],
    ttlMs: number,
  ): Promise<void> {
    const entry = this.indexes.get(indexKey);
    if (!entry || entry.expiresAt <= this.now()) {
      this.indexes.set(indexKey, {
        members: new Set(members),
        expiresAt: this.now() + ttlMs,
      });
      return;
    }
    for (const member of members) entry.members.add(member);
    entry.expiresAt = this.now() + ttlMs;
  }

  async indexMembers(indexKey: string): Promise<string[]> {
    const entry = this.indexes.get(indexKey);
    if (!entry) return [];
    if (entry.expiresAt <= this.now()) {
      this.indexes.delete(indexKey);
      return [];
    }
    return Array.from(entry.members);
  }

  isHealthy(): boolean {
    return true;
  }

  clear(): void {
    this.store.clear();
    this.indexes.clear();
  }

  get size(): number {
    return this.store.size;
  }
}
