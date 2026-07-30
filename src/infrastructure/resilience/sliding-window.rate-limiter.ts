import { RateLimitExceededError } from './rate-limiter';
import type { RateLimiter, RequestPriority } from './rate-limiter';

export interface SlidingWindowOptions {
  limit: number;
  windowMs: number;
  headroom?: number;
  backgroundFloor?: number;
  maxQueue?: number;
  now?: () => number;
}

export class SlidingWindowRateLimiter implements RateLimiter {
  private readonly effectiveLimit: number;
  private readonly windowMs: number;
  private readonly backgroundFloor: number;
  private readonly now: () => number;

  private readonly timestamps: Float64Array;
  private head = 0;
  private tail = 0;
  private count = 0;

  private waiters: Array<{
    resolve: () => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null> = [];
  private queueHead = 0;
  private activeWaiters = 0;
  private readonly maxQueue: number;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;

  private granted = 0;
  private rejected = 0;

  constructor(options: SlidingWindowOptions) {
    const headroom = options.headroom ?? 0;
    this.effectiveLimit = Math.max(1, options.limit - headroom);
    this.windowMs = options.windowMs;
    this.backgroundFloor = options.backgroundFloor ?? 0;
    this.maxQueue = options.maxQueue ?? 2000;
    this.now = options.now ?? (() => performance.now());
    this.timestamps = new Float64Array(this.effectiveLimit);
  }

  private evict(): void {
    const cutoff = this.now() - this.windowMs;
    while (this.count > 0 && this.timestamps[this.head] <= cutoff) {
      this.head = (this.head + 1) % this.timestamps.length;
      this.count--;
    }
  }

  tryAcquire(priority: RequestPriority = 'user'): boolean {
    this.evict();
    const floor = priority === 'background' ? this.backgroundFloor : 0;
    if (this.count + floor >= this.effectiveLimit) return false;
    this.timestamps[this.tail] = this.now();
    this.tail = (this.tail + 1) % this.timestamps.length;
    this.count++;
    this.granted++;
    return true;
  }

  private get queueLength(): number {
    return this.activeWaiters;
  }

  async acquire(
    priority: RequestPriority = 'user',
    timeoutMs = 5000,
  ): Promise<void> {
    if (this.tryAcquire(priority)) return;
    if (priority === 'background') {
      this.rejected++;
      throw new RateLimitExceededError(
        'sin presupuesto para trafico de fondo (piso reservado para usuarios)',
      );
    }
    if (this.queueLength >= this.maxQueue) {
      this.rejected++;
      throw new RateLimitExceededError('cola de espera saturada');
    }
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        for (let i = this.queueHead; i < this.waiters.length; i++) {
          if (this.waiters[i]?.timer === timer) {
            this.waiters[i] = null;
            this.activeWaiters--;
            break;
          }
        }
        if (this.activeWaiters === 0) this.resetQueue();
        this.rejected++;
        reject(new RateLimitExceededError('timeout esperando presupuesto'));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, timer });
      this.activeWaiters++;
      this.scheduleDrain();
    });
  }

  private scheduleDrain(): void {
    if (this.drainTimer || this.queueLength === 0) return;
    this.evict();
    let delay = 5;
    if (this.count > 0) {
      delay = Math.max(
        5,
        this.timestamps[this.head] + this.windowMs - this.now() + 1,
      );
    }
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      this.drain();
      this.scheduleDrain();
    }, delay);
    this.drainTimer.unref?.();
  }

  private drain(): void {
    this.evict();
    while (
      this.queueHead < this.waiters.length &&
      this.count < this.effectiveLimit
    ) {
      const waiter = this.waiters[this.queueHead];
      this.waiters[this.queueHead] = null;
      this.queueHead++;
      if (!waiter) continue;
      clearTimeout(waiter.timer);
      this.activeWaiters--;
      this.timestamps[this.tail] = this.now();
      this.tail = (this.tail + 1) % this.timestamps.length;
      this.count++;
      this.granted++;
      waiter.resolve();
    }
    if (this.queueHead >= this.waiters.length) this.resetQueue();
  }

  private resetQueue(): void {
    this.waiters = [];
    this.queueHead = 0;
    this.activeWaiters = 0;
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
  }

  get availableTokens(): number {
    this.evict();
    return this.effectiveLimit - this.count;
  }

  stats(): Record<string, number | string> {
    return {
      strategy: 'sliding-window',
      disponibles: this.availableTokens,
      limite: this.effectiveLimit,
      ventanaMs: this.windowMs,
      encolados: this.queueLength,
      otorgados: this.granted,
      rechazados: this.rejected,
    };
  }
}
