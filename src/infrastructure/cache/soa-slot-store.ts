import type { Slot } from '../../domain/model/slot';

interface SoaEntry {
  count: number;
  buffer: ArrayBuffer;
  bytes: number;
  storedAt: number;
  softExpiresAt: number;
  hardExpiresAt: number;
  mustRevalidate: boolean;
}

interface SoaColumns {
  price: Float64Array;
  datetimeId: Uint32Array;
  startId: Uint32Array;
  endId: Uint32Array;
  duration: Uint16Array;
  priority: Int16Array;
}

const BYTES_PER_SLOT = 24;
const MAX_UINT16 = 65535;
const MIN_INT16 = -32768;
const MAX_INT16 = 32767;

function columns(buffer: ArrayBuffer, n: number): SoaColumns {
  return {
    price: new Float64Array(buffer, 0, n),
    datetimeId: new Uint32Array(buffer, 8 * n, n),
    startId: new Uint32Array(buffer, 12 * n, n),
    endId: new Uint32Array(buffer, 16 * n, n),
    duration: new Uint16Array(buffer, 20 * n, n),
    priority: new Int16Array(buffer, 22 * n, n),
  };
}

const clamp = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;

export interface SoaReadResult {
  slots: Slot[];
  isStale: boolean;
  mustRevalidate: boolean;
  storedAt: number;
}

export interface SoaSlotStoreOptions {
  maxBytes?: number;
  maxDictSize?: number;
  now?: () => number;
}

const ENTRY_OVERHEAD_BYTES = 96 + 80;

export class SoaSlotStore {
  private readonly entries = new Map<string, SoaEntry>();
  private readonly dict = new Map<string, number>();
  private strings: string[] = [];
  private readonly maxBytes: number;
  private maxDictSize: number;
  private readonly now: () => number;
  private usedBytes = 0;
  private slotCount = 0;

  private hits = 0;
  private misses = 0;
  private evictions = 0;

  constructor(options: SoaSlotStoreOptions = {}) {
    this.maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
    this.maxDictSize = options.maxDictSize ?? 20000;
    this.now = options.now ?? Date.now;
  }

  private intern(value: string): number {
    const existing = this.dict.get(value);
    if (existing !== undefined) return existing;
    const id = this.strings.length;
    this.strings.push(value);
    this.dict.set(value, id);
    return id;
  }

  set(key: string, slots: Slot[], softTtlMs: number, hardTtlMs: number): void {
    const n = slots.length;
    const t = this.now();
    const entry: SoaEntry = {
      count: n,
      buffer: new ArrayBuffer(n * BYTES_PER_SLOT),
      bytes: ENTRY_OVERHEAD_BYTES + n * BYTES_PER_SLOT + key.length * 2,
      storedAt: t,
      softExpiresAt: t + softTtlMs,
      hardExpiresAt: t + hardTtlMs,
      mustRevalidate: false,
    };

    const col = columns(entry.buffer, n);
    for (let i = 0; i < n; i++) {
      const s = slots[i];
      col.price[i] = s.price;
      col.duration[i] = clamp(Math.round(s.duration), 0, MAX_UINT16);
      col.priority[i] = clamp(Math.round(s._priority), MIN_INT16, MAX_INT16);
      col.startId[i] = this.intern(s.start);
      col.endId[i] = this.intern(s.end);
      col.datetimeId[i] = this.intern(s.datetime);
    }

    const previous = this.entries.get(key);
    if (previous) {
      this.usedBytes -= previous.bytes;
      this.slotCount -= previous.count;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.usedBytes += entry.bytes;
    this.slotCount += n;

    this.evictIfNeeded();
    if (this.dict.size > this.maxDictSize) this.compactDictionary();
  }

  get(key: string): SoaReadResult | null {
    const entry = this.touch(key);
    if (!entry) return null;
    return {
      slots: this.materialize(entry),
      isStale: this.now() > entry.softExpiresAt,
      mustRevalidate: entry.mustRevalidate,
      storedAt: entry.storedAt,
    };
  }

  peek(
    key: string,
  ): { isStale: boolean; mustRevalidate: boolean; storedAt: number } | null {
    const entry = this.touch(key);
    if (!entry) return null;
    return {
      isStale: this.now() > entry.softExpiresAt,
      mustRevalidate: entry.mustRevalidate,
      storedAt: entry.storedAt,
    };
  }

  private touch(key: string): SoaEntry | null {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    if (this.now() > entry.hardExpiresAt) {
      this.remove(key, entry);
      this.misses++;
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.hits++;
    return entry;
  }

  private remove(key: string, entry: SoaEntry): void {
    this.entries.delete(key);
    this.usedBytes -= entry.bytes;
    this.slotCount -= entry.count;
  }

  private materialize(entry: SoaEntry): Slot[] {
    const n = entry.count;
    const out: Slot[] = new Array(n);
    const strings = this.strings;
    const col = columns(entry.buffer, n);
    for (let i = 0; i < n; i++) {
      out[i] = {
        price: col.price[i],
        duration: col.duration[i],
        datetime: strings[col.datetimeId[i]],
        start: strings[col.startId[i]],
        end: strings[col.endId[i]],
        _priority: col.priority[i],
      };
    }
    return out;
  }

  delete(key: string): boolean {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.remove(key, entry);
    return true;
  }

  deleteByPrefix(prefix: string): number {
    let removed = 0;
    for (const [key, entry] of this.entries) {
      if (key.startsWith(prefix)) {
        this.remove(key, entry);
        removed++;
      }
    }
    return removed;
  }

  deleteMany(keys: string[]): number {
    let removed = 0;
    for (const key of keys) if (this.delete(key)) removed++;
    return removed;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  keys(): string[] {
    return Array.from(this.entries.keys());
  }

  clear(): void {
    this.entries.clear();
    this.dict.clear();
    this.strings = [];
    this.usedBytes = 0;
    this.slotCount = 0;
  }

  private evictIfNeeded(): void {
    if (this.usedBytes <= this.maxBytes) return;

    const t = this.now();
    for (const [key, entry] of this.entries) {
      if (t > entry.hardExpiresAt) this.remove(key, entry);
      if (this.usedBytes <= this.maxBytes) return;
    }

    for (const [key, entry] of this.entries) {
      this.remove(key, entry);
      this.evictions++;
      if (this.usedBytes <= this.maxBytes) break;
    }
  }

  private compactDictionary(): void {
    const nextDict = new Map<string, number>();
    const nextStrings: string[] = [];
    const remap = (id: number): number => {
      const value = this.strings[id];
      const existing = nextDict.get(value);
      if (existing !== undefined) return existing;
      const nextId = nextStrings.length;
      nextStrings.push(value);
      nextDict.set(value, nextId);
      return nextId;
    };
    for (const entry of this.entries.values()) {
      const col = columns(entry.buffer, entry.count);
      for (let i = 0; i < entry.count; i++) {
        col.startId[i] = remap(col.startId[i]);
        col.endId[i] = remap(col.endId[i]);
        col.datetimeId[i] = remap(col.datetimeId[i]);
      }
    }
    this.dict.clear();
    for (const [value, id] of nextDict) this.dict.set(value, id);
    this.strings = nextStrings;

    if (this.dict.size * 2 > this.maxDictSize) {
      this.maxDictSize = this.dict.size * 2;
    }
  }

  stats() {
    const total = this.hits + this.misses;
    return {
      entries: this.entries.size,
      slots: this.slotCount,
      usedBytes: this.usedBytes,
      maxBytes: this.maxBytes,
      dictSize: this.dict.size,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      hitRate: total === 0 ? 0 : this.hits / total,
    };
  }
}
