import { Injectable, Logger } from '@nestjs/common';

import { Club } from '../../domain/model/club';
import { Court } from '../../domain/model/court';
import { Slot } from '../../domain/model/slot';
import { AlquilaTuCanchaClient } from '../../domain/ports/aquila-tu-cancha.client';
import {
  CircuitBreaker,
  CircuitOpenError,
} from '../resilience/circuit-breaker';
import type { RateLimiter, RequestPriority } from '../resilience/rate-limiter';

export interface ResilientClientOptions {
  acquireTimeoutMs: number;
  maxRetries?: number;
}

@Injectable()
export class ResilientAlquilaTuCanchaClient implements AlquilaTuCanchaClient {
  private readonly logger = new Logger(ResilientAlquilaTuCanchaClient.name);
  private readonly maxRetries: number;

  constructor(
    private readonly inner: AlquilaTuCanchaClient,
    private readonly rateLimiter: RateLimiter,
    private readonly circuitBreaker: CircuitBreaker,
    private readonly options: ResilientClientOptions,
  ) {
    this.maxRetries = options.maxRetries ?? 2;
  }

  private async guard<T>(
    fn: () => Promise<T>,
    priority: RequestPriority,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (!this.circuitBreaker.canAttempt()) {
        throw new CircuitOpenError('circuito abierto: upstream degradado');
      }
      await this.rateLimiter.acquire(priority, this.options.acquireTimeoutMs);
      try {
        return await this.circuitBreaker.execute(fn, (e) =>
          this.esFalloDeUpstream(e),
        );
      } catch (error) {
        lastError = error;
        if (!this.isRetryable(error) || attempt === this.maxRetries)
          throw error;
        await this.sleep(this.backoffMs(attempt));
      }
    }
    throw lastError;
  }

  private esFalloDeUpstream(error: unknown): boolean {
    const e = error as { response?: { status?: number } };
    const status = e?.response?.status;
    if (status === undefined) return true;
    if (status === 429 || status >= 500) return true;
    return false;
  }

  private isRetryable(error: unknown): boolean {
    const e = error as {
      response?: { status?: number };
      isCircuitOpen?: boolean;
      isRateLimit?: boolean;
    };
    if (e?.isCircuitOpen || e?.isRateLimit) return false;
    const status = e?.response?.status;
    if (status === undefined) return true;
    return status === 429 || status >= 500;
  }

  private backoffMs(attempt: number): number {
    const base = Math.min(2000, 200 * Math.pow(2, attempt));
    return Math.floor(Math.random() * base);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  getClubs(
    placeId: string,
    priority: RequestPriority = 'user',
  ): Promise<Club[]> {
    return this.guard(() => this.inner.getClubs(placeId), priority);
  }

  getCourts(
    clubId: number,
    priority: RequestPriority = 'user',
  ): Promise<Court[]> {
    return this.guard(() => this.inner.getCourts(clubId), priority);
  }

  getAvailableSlots(
    clubId: number,
    courtId: number,
    date: Date,
    priority: RequestPriority = 'user',
  ): Promise<Slot[]> {
    return this.guard(
      () => this.inner.getAvailableSlots(clubId, courtId, date),
      priority,
    );
  }

  stats() {
    return {
      rateLimiter: this.rateLimiter.stats(),
      circuitBreaker: this.circuitBreaker.stats(),
    };
  }
}
