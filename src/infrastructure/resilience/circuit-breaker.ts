export type CircuitState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerOptions {
  failureThreshold: number;
  openDurationMs: number;
  successThreshold: number;
  now?: () => number;
}

export class CircuitBreaker {
  private state: CircuitState = 'closed';
  private failures = 0;
  private successes = 0;
  private openedAt = 0;
  private probeInFlight = false;
  private readonly now: () => number;
  private readonly options: CircuitBreakerOptions;
  private transitions = 0;

  constructor(options: CircuitBreakerOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  get currentState(): CircuitState {
    this.maybeHalfOpen();
    return this.state;
  }

  private maybeHalfOpen(): void {
    if (
      this.state === 'open' &&
      this.now() - this.openedAt >= this.options.openDurationMs
    ) {
      this.state = 'half-open';
      this.successes = 0;
      this.transitions++;
    }
  }

  canAttempt(): boolean {
    this.maybeHalfOpen();
    if (this.state === 'open') return false;
    if (this.state === 'half-open' && this.probeInFlight) return false;
    return true;
  }

  onSuccess(): void {
    this.probeInFlight = false;
    if (this.state === 'half-open') {
      this.successes++;
      if (this.successes >= this.options.successThreshold) {
        this.state = 'closed';
        this.failures = 0;
        this.transitions++;
      }
      return;
    }
    this.failures = 0;
  }

  onFailure(): void {
    this.probeInFlight = false;
    if (this.state === 'half-open') {
      this.state = 'open';
      this.openedAt = this.now();
      this.transitions++;
      return;
    }
    this.failures++;
    if (this.failures >= this.options.failureThreshold) {
      this.state = 'open';
      this.openedAt = this.now();
      this.transitions++;
    }
  }

  async execute<T>(
    fn: () => Promise<T>,
    esFalloDeUpstream: (error: unknown) => boolean = () => true,
  ): Promise<T> {
    if (!this.canAttempt()) {
      throw new CircuitOpenError('circuito abierto: upstream degradado');
    }
    if (this.state === 'half-open') this.probeInFlight = true;
    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      if (esFalloDeUpstream(error)) this.onFailure();
      else this.onSuccess();
      throw error;
    }
  }

  stats() {
    return {
      state: this.state,
      failures: this.failures,
      transitions: this.transitions,
    };
  }
}

export class CircuitOpenError extends Error {
  readonly isCircuitOpen = true;
  constructor(message: string) {
    super(message);
    this.name = 'CircuitOpenError';
  }
}
