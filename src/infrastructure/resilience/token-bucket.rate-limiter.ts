import { RateLimitExceededError } from './rate-limiter';
import type { RateLimiter, RequestPriority } from './rate-limiter';

export interface RateLimiterOptions {
  capacity: number;
  refillPerSecond: number;
  backgroundFloor?: number;
  now?: () => number;
}

export class TokenBucketRateLimiter implements RateLimiter {
  private tokens: number;
  private lastRefill: number;
  private readonly capacity: number;
  private readonly refillPerSecond: number;
  private readonly backgroundFloor: number;
  private readonly now: () => number;
  private readonly waiters: Array<{
    resolve: () => void;
    reject: (e: Error) => void;
    priority: RequestPriority;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private granted = 0;
  private rejected = 0;
  private waitedMs = 0;

  constructor(options: RateLimiterOptions) {
    this.capacity = options.capacity;
    this.refillPerSecond = options.refillPerSecond;
    this.backgroundFloor = options.backgroundFloor ?? 0;
    this.now = options.now ?? Date.now;
    this.tokens = options.capacity;
    this.lastRefill = this.now();
  }

  private refill(): void {
    const t = this.now();
    const elapsedSeconds = (t - this.lastRefill) / 1000;
    if (elapsedSeconds <= 0) return;
    this.tokens = Math.min(
      this.capacity,
      this.tokens + elapsedSeconds * this.refillPerSecond,
    );
    this.lastRefill = t;
  }

  tryAcquire(priority: RequestPriority = 'user'): boolean {
    this.refill();
    const floor = priority === 'background' ? this.backgroundFloor : 0;
    if (this.tokens >= 1 + floor) {
      this.tokens -= 1;
      this.granted++;
      return true;
    }
    return false;
  }

  async acquire(
    priority: RequestPriority = 'user',
    timeoutMs = 5000,
  ): Promise<void> {
    if (this.tryAcquire(priority)) return;
    if (priority === 'background') {
      this.rejected++;
      throw new RateLimitExceededError('sin presupuesto para trafico de fondo');
    }
    const start = this.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex((w) => w.timer === timer);
        if (index >= 0) this.waiters.splice(index, 1);
        this.rejected++;
        reject(new RateLimitExceededError('timeout esperando un token'));
      }, timeoutMs);
      this.waiters.push({ resolve, reject, priority, timer });
      this.scheduleDrain();
    });
    this.waitedMs += this.now() - start;
  }

  private drainTimer: ReturnType<typeof setTimeout> | null = null;

  private scheduleDrain(): void {
    if (this.drainTimer || this.waiters.length === 0) return;
    const delay = Math.max(10, Math.ceil(1000 / this.refillPerSecond / 4));
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      this.drain();
      this.scheduleDrain();
    }, delay);
  }

  private drain(): void {
    this.refill();
    while (this.waiters.length > 0 && this.tokens >= 1) {
      const waiter = this.waiters.shift();
      if (!waiter) break;
      clearTimeout(waiter.timer);
      this.tokens -= 1;
      this.granted++;
      waiter.resolve();
    }
  }

  get availableTokens(): number {
    this.refill();
    return this.tokens;
  }

  stats(): Record<string, number | string> {
    return {
      strategy: 'token-bucket',
      disponibles: Math.floor(this.availableTokens),
      limite: this.capacity,
      encolados: this.waiters.length,
      otorgados: this.granted,
      rechazados: this.rejected,
      esperaPromedioMs:
        this.granted === 0 ? 0 : Math.round(this.waitedMs / this.granted),
    };
  }
}
