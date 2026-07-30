export const RATE_LIMITER = 'RATE_LIMITER';

export type RequestPriority = 'user' | 'background';

export interface RateLimiter {
  tryAcquire(priority?: RequestPriority): boolean;
  acquire(priority?: RequestPriority, timeoutMs?: number): Promise<void>;
  readonly availableTokens: number;
  stats(): Record<string, number | string>;
}

export class RateLimitExceededError extends Error {
  readonly isRateLimit = true;
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitExceededError';
  }
}
