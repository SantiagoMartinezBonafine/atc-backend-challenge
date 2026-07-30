export class SingleFlight {
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private coalesced = 0;
  private executed = 0;

  async run<T>(key: string, factory: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) {
      this.coalesced++;
      return existing as Promise<T>;
    }
    this.executed++;
    const promise = (async () => factory())().finally(() => {
      this.inFlight.delete(key);
    });
    this.inFlight.set(key, promise);
    return promise as Promise<T>;
  }

  get size(): number {
    return this.inFlight.size;
  }

  stats() {
    return { executed: this.executed, coalesced: this.coalesced };
  }
}
