import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';

import { CachePort, CacheReadResult } from '../../domain/ports/cache.port';

interface StoredEnvelope<T> {
  v: T;
  t: number;
  s: number;
  r?: 1;
}

export interface RedisCacheOptions {
  url: string;
  keyPrefix?: string;
  connectTimeoutMs?: number;
  commandTimeoutMs?: number;
}

@Injectable()
export class RedisCacheAdapter implements CachePort, OnModuleDestroy {
  private readonly logger = new Logger(RedisCacheAdapter.name);
  private readonly client: Redis;
  private healthy = false;

  constructor(private readonly options: RedisCacheOptions) {
    this.client = new Redis(options.url, {
      keyPrefix: options.keyPrefix ?? '',
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: options.connectTimeoutMs ?? 1000,
      commandTimeout: options.commandTimeoutMs ?? 250,
      lazyConnect: false,
      retryStrategy: (times: number) => Math.min(times * 200, 5000),
    });
    this.client.on('ready', () => {
      this.healthy = true;
      this.logger.log('Redis conectado');
    });
    this.client.on('error', (error: Error) => {
      if (this.healthy) this.logger.warn(`Redis degradado: ${error.message}`);
      this.healthy = false;
    });
    this.client.on('end', () => {
      this.healthy = false;
    });
  }

  isHealthy(): boolean {
    return this.healthy;
  }

  async get<T>(key: string): Promise<CacheReadResult<T> | null> {
    if (!this.healthy) return null;
    try {
      const raw = await this.client.get(key);
      return raw === null ? null : this.decode<T>(raw);
    } catch (error) {
      this.logger.debug(`get ${key} fallo: ${(error as Error).message}`);
      return null;
    }
  }

  async getMany<T>(keys: string[]): Promise<(CacheReadResult<T> | null)[]> {
    if (!this.healthy || keys.length === 0) return keys.map(() => null);
    try {
      const raws = await this.client.mget(...keys);
      return raws.map((raw) => (raw === null ? null : this.decode<T>(raw)));
    } catch (error) {
      this.logger.debug(`mget fallo: ${(error as Error).message}`);
      return keys.map(() => null);
    }
  }

  private decode<T>(raw: string): CacheReadResult<T> | null {
    try {
      const envelope = JSON.parse(raw) as StoredEnvelope<T>;
      return {
        value: envelope.v,
        isStale: Date.now() > envelope.s,
        mustRevalidate: envelope.r === 1,
        storedAt: envelope.t,
      };
    } catch {
      return null;
    }
  }

  async set<T>(
    key: string,
    value: T,
    softTtlMs: number,
    hardTtlMs: number,
  ): Promise<void> {
    if (!this.healthy) return;
    const now = Date.now();
    const envelope: StoredEnvelope<T> = {
      v: value,
      t: now,
      s: now + softTtlMs,
    };
    try {
      await this.client.set(key, JSON.stringify(envelope), 'PX', hardTtlMs);
    } catch (error) {
      this.logger.debug(`set ${key} fallo: ${(error as Error).message}`);
    }
  }

  async del(keys: string[]): Promise<void> {
    if (!this.healthy || keys.length === 0) return;
    try {
      await this.client.del(...keys);
    } catch (error) {
      this.logger.debug(`del fallo: ${(error as Error).message}`);
    }
  }

  async expire(keys: string[]): Promise<void> {
    if (!this.healthy || keys.length === 0) return;
    try {
      const raws = await this.client.mget(...keys);
      const pipeline = this.client.pipeline();
      let pendientes = 0;
      for (let i = 0; i < keys.length; i++) {
        const raw = raws[i];
        if (raw === null) continue;
        try {
          const envelope = JSON.parse(raw) as StoredEnvelope<unknown>;
          envelope.s = 0;
          envelope.r = 1;
          pipeline.set(keys[i], JSON.stringify(envelope), 'KEEPTTL');
          pendientes++;
        } catch {
          continue;
        }
      }
      if (pendientes > 0) await pipeline.exec();
    } catch (error) {
      this.logger.debug(`expire fallo: ${(error as Error).message}`);
    }
  }

  async indexAdd(
    indexKey: string,
    members: string[],
    ttlMs: number,
  ): Promise<void> {
    if (!this.healthy || members.length === 0) return;
    try {
      const pipeline = this.client.pipeline();
      pipeline.sadd(indexKey, ...members);
      pipeline.pexpire(indexKey, ttlMs);
      await pipeline.exec();
    } catch (error) {
      this.logger.debug(`indexAdd fallo: ${(error as Error).message}`);
    }
  }

  async indexMembers(indexKey: string): Promise<string[]> {
    if (!this.healthy) return [];
    try {
      return await this.client.smembers(indexKey);
    } catch {
      return [];
    }
  }

  get raw(): Redis {
    return this.client;
  }

  async onModuleDestroy(): Promise<void> {
    try {
      await this.client.quit();
    } catch {
      this.client.disconnect();
    }
  }
}
