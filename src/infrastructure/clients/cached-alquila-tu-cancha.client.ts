import { Injectable, Logger } from '@nestjs/common';

import { AppConfig } from '../../config/configuration';
import { Club } from '../../domain/model/club';
import { Court } from '../../domain/model/court';
import { Slot } from '../../domain/model/slot';
import { CachePort } from '../../domain/ports/cache.port';
import { CacheKeys, toDateKey } from '../cache/cache-keys';
import { EntityL1Cache } from '../cache/entity-l1.cache';
import {
  InvalidationBus,
  InvalidationMessage,
} from '../cache/invalidation.bus';
import { SoaSlotStore } from '../cache/soa-slot-store';
import { SingleFlight } from '../resilience/single-flight';
import type { RequestPriority } from '../resilience/rate-limiter';
import { PrioritizedAlquilaTuCanchaClient } from './prioritized-client';

@Injectable()
export class CachedAlquilaTuCanchaClient
  implements PrioritizedAlquilaTuCanchaClient
{
  private readonly logger = new Logger(CachedAlquilaTuCanchaClient.name);
  private readonly singleFlight = new SingleFlight();
  private readonly clubsL1: EntityL1Cache<Club[]>;
  private readonly courtsL1: EntityL1Cache<Court[]>;
  private readonly staleServed = { count: 0 };
  private readonly rescued = { count: 0 };
  private readonly revalidations = { count: 0 };

  constructor(
    private readonly upstream: PrioritizedAlquilaTuCanchaClient,
    private readonly l2: CachePort,
    private readonly slotsL1: SoaSlotStore,
    private readonly config: AppConfig,
    private readonly bus: InvalidationBus,
  ) {
    this.clubsL1 = new EntityL1Cache<Club[]>(config.l1.entitiesMaxEntries);
    this.courtsL1 = new EntityL1Cache<Court[]>(config.l1.entitiesMaxEntries);
    this.bus.onInvalidate((message) => this.applyLocalInvalidation(message));
  }

  async getClubs(
    placeId: string,
    priority: RequestPriority = 'user',
  ): Promise<Club[]> {
    const key = CacheKeys.clubs(placeId);

    if (this.config.l1.enabled) {
      const l1 = this.clubsL1.get(key);
      if (l1 && !l1.isStale) return l1.value;
      if (l1) {
        this.staleServed.count++;
        this.refreshInBackground(key, () => this.fetchClubs(placeId));
        return l1.value;
      }
    }

    const l2 = await this.l2.get<Club[]>(key);
    if (l2) {
      this.populateClubsL1(key, l2.value, l2.storedAt);
      if (!l2.isStale) return l2.value;
      if (l2.mustRevalidate) {
        return this.revalidarAcotado(
          key,
          () => this.fetchClubs(placeId),
          l2.value,
        );
      }
      this.staleServed.count++;
      this.refreshInBackground(key, () => this.fetchClubs(placeId));
      return l2.value;
    }

    try {
      return await this.singleFlight.run(key, () =>
        this.fetchClubs(placeId, priority),
      );
    } catch (error) {
      const rescued = await this.rescue<Club[]>(key);
      if (rescued) return rescued;
      throw error;
    }
  }

  private async fetchClubs(
    placeId: string,
    priority: RequestPriority = 'background',
  ): Promise<Club[]> {
    const clubs = await this.upstream.getClubs(placeId, priority);
    const key = CacheKeys.clubs(placeId);
    this.populateClubsL1(key, clubs);
    await this.l2.set(
      key,
      clubs,
      this.config.ttl.clubsSoftMs,
      this.config.ttl.clubsHardMs,
    );
    await this.indexClubs(placeId, clubs);
    return clubs;
  }

  private populateClubsL1(key: string, clubs: Club[], storedAt?: number): void {
    if (!this.config.l1.enabled) return;
    const [soft, hard] = this.remainingTtl(storedAt);
    this.clubsL1.set(key, clubs, soft, hard);
  }

  private remainingTtl(storedAt?: number): [number, number] {
    const { softTtlMs, hardTtlMs } = this.config.l1;
    if (storedAt === undefined) return [softTtlMs, hardTtlMs];
    const age = Math.max(0, Date.now() - storedAt);
    return [Math.max(0, softTtlMs - age), Math.max(0, hardTtlMs - age)];
  }

  private async indexClubs(placeId: string, clubs: Club[]): Promise<void> {
    const ttl = this.config.ttl.indexMs;
    const ids = clubs.map((club) => String(club.id));
    await Promise.all([
      this.l2.indexAdd(CacheKeys.idxPlaces(), [placeId], ttl),
      this.l2.indexAdd(CacheKeys.idxPlaceClubs(placeId), ids, ttl),
      ...clubs.map((club) =>
        this.l2.indexAdd(CacheKeys.idxClubPlaces(club.id), [placeId], ttl),
      ),
    ]);
  }

  async getCourts(
    clubId: number,
    priority: RequestPriority = 'user',
  ): Promise<Court[]> {
    const key = CacheKeys.courts(clubId);

    if (this.config.l1.enabled) {
      const l1 = this.courtsL1.get(key);
      if (l1 && !l1.isStale) return l1.value;
      if (l1) {
        this.staleServed.count++;
        this.refreshInBackground(key, () => this.fetchCourts(clubId));
        return l1.value;
      }
    }

    const l2 = await this.l2.get<Court[]>(key);
    if (l2) {
      this.populateCourtsL1(key, l2.value, l2.storedAt);
      if (!l2.isStale) return l2.value;
      if (l2.mustRevalidate) {
        return this.revalidarAcotado(
          key,
          () => this.fetchCourts(clubId),
          l2.value,
        );
      }
      this.staleServed.count++;
      this.refreshInBackground(key, () => this.fetchCourts(clubId));
      return l2.value;
    }

    try {
      return await this.singleFlight.run(key, () =>
        this.fetchCourts(clubId, priority),
      );
    } catch (error) {
      const rescued = await this.rescue<Court[]>(key);
      if (rescued) return rescued;
      throw error;
    }
  }

  private async fetchCourts(
    clubId: number,
    priority: RequestPriority = 'background',
  ): Promise<Court[]> {
    const courts = await this.upstream.getCourts(clubId, priority);
    const key = CacheKeys.courts(clubId);
    this.populateCourtsL1(key, courts);
    await this.l2.set(
      key,
      courts,
      this.config.ttl.courtsSoftMs,
      this.config.ttl.courtsHardMs,
    );
    await this.l2.indexAdd(
      CacheKeys.idxClubCourts(clubId),
      courts.map((court) => String(court.id)),
      this.config.ttl.indexMs,
    );
    return courts;
  }

  private populateCourtsL1(
    key: string,
    courts: Court[],
    storedAt?: number,
  ): void {
    if (!this.config.l1.enabled) return;
    const [soft, hard] = this.remainingTtl(storedAt);
    this.courtsL1.set(key, courts, soft, hard);
  }

  async getAvailableSlots(
    clubId: number,
    courtId: number,
    date: Date,
    priority: RequestPriority = 'user',
  ): Promise<Slot[]> {
    const dateKey = toDateKey(date);
    const key = CacheKeys.slots(clubId, courtId, dateKey);

    if (this.config.l1.enabled) {
      const l1 = this.slotsL1.get(key);
      if (l1 && !l1.isStale) return l1.slots;
      if (l1) {
        this.staleServed.count++;
        this.refreshInBackground(key, () =>
          this.fetchSlots(clubId, courtId, date, dateKey),
        );
        return l1.slots;
      }
    }

    const l2 = await this.l2.get<Slot[]>(key);
    if (l2) {
      this.populateSlotsL1(key, l2.value, l2.storedAt);
      if (!l2.isStale) return l2.value;
      if (l2.mustRevalidate) {
        return this.revalidarAcotado(
          key,
          () => this.fetchSlots(clubId, courtId, date, dateKey),
          l2.value,
        );
      }
      this.staleServed.count++;
      this.refreshInBackground(key, () =>
        this.fetchSlots(clubId, courtId, date, dateKey),
      );
      return l2.value;
    }

    try {
      return await this.singleFlight.run(key, () =>
        this.fetchSlots(clubId, courtId, date, dateKey, priority),
      );
    } catch (error) {
      const rescued = await this.rescue<Slot[]>(key);
      if (rescued) return rescued;
      throw error;
    }
  }

  async prefetchAvailableSlots(
    clubId: number,
    courtIds: number[],
    date: Date,
  ): Promise<Map<number, Slot[]>> {
    const dateKey = toDateKey(date);
    const found = new Map<number, Slot[]>();
    const pendingIds: number[] = [];
    const pendingKeys: string[] = [];

    for (const courtId of courtIds) {
      const key = CacheKeys.slots(clubId, courtId, dateKey);
      if (this.config.l1.enabled) {
        const meta = this.slotsL1.peek(key);
        if (meta && !meta.isStale) {
          const l1 = this.slotsL1.get(key);
          if (l1) {
            found.set(courtId, l1.slots);
            continue;
          }
        }
      }
      pendingIds.push(courtId);
      pendingKeys.push(key);
    }

    if (pendingKeys.length === 0) return found;

    const results = await this.l2.getMany<Slot[]>(pendingKeys);
    for (let i = 0; i < results.length; i++) {
      const result = results[i];
      if (result && !result.isStale) {
        this.populateSlotsL1(pendingKeys[i], result.value, result.storedAt);
        found.set(pendingIds[i], result.value);
      }
    }
    return found;
  }

  private async fetchSlots(
    clubId: number,
    courtId: number,
    date: Date,
    dateKey: string,
    priority: RequestPriority = 'background',
  ): Promise<Slot[]> {
    const slots = await this.upstream.getAvailableSlots(
      clubId,
      courtId,
      date,
      priority,
    );
    const key = CacheKeys.slots(clubId, courtId, dateKey);
    this.populateSlotsL1(key, slots);
    await this.l2.set(
      key,
      slots,
      this.config.ttl.slotsSoftMs,
      this.config.ttl.slotsHardMs,
    );
    await this.l2.indexAdd(
      CacheKeys.idxCourtDates(clubId, courtId),
      [dateKey],
      this.config.ttl.indexMs,
    );
    return slots;
  }

  private populateSlotsL1(key: string, slots: Slot[], storedAt?: number): void {
    if (!this.config.l1.enabled) return;
    const [soft, hard] = this.remainingTtl(storedAt);
    this.slotsL1.set(key, slots, soft, hard);
  }

  private async rescue<T>(key: string): Promise<T | null> {
    const l2 = await this.l2.get<T>(key);
    if (l2) {
      this.rescued.count++;
      this.logger.warn(`Upstream fallo: se sirve valor stale de ${key}`);
      return l2.value;
    }
    return null;
  }

  private async revalidarAcotado<T>(
    key: string,
    fetch: () => Promise<T>,
    valorViejo: T,
  ): Promise<T> {
    const limite = this.config.ttl.revalidateTimeoutMs;
    const enVuelo = this.singleFlight.run(key, fetch).catch(() => valorViejo);
    let temporizador: ReturnType<typeof setTimeout> | undefined;
    const porTiempo = new Promise<T>((resolve) => {
      temporizador = setTimeout(() => resolve(valorViejo), limite);
    });
    try {
      this.revalidations.count++;
      return await Promise.race([enVuelo, porTiempo]);
    } finally {
      if (temporizador) clearTimeout(temporizador);
    }
  }

  private refreshInBackground(
    key: string,
    fetch: () => Promise<unknown>,
  ): void {
    void this.singleFlight
      .run(key, fetch)
      .catch((error: Error) =>
        this.logger.debug(`refresco de ${key} fallo: ${error.message}`),
      );
  }

  private applyLocalInvalidation(message: InvalidationMessage): void {
    switch (message.kind) {
      case 'clubs-list':
        this.clubsL1.delete(CacheKeys.clubs(message.placeId));
        break;
      case 'courts':
        this.courtsL1.delete(CacheKeys.courts(message.clubId));
        break;
      case 'slots': {
        const { clubId, courtId, dates } = message;
        if (dates.length > 0) {
          this.slotsL1.deleteMany(
            dates.map((date) => CacheKeys.slots(clubId, courtId, date)),
          );
        } else {
          this.slotsL1.deleteByPrefix(CacheKeys.slotsPrefix(clubId, courtId));
        }
        break;
      }
    }
  }

  stats() {
    return {
      clubsL1: this.clubsL1.stats(),
      courtsL1: this.courtsL1.stats(),
      slotsL1: this.slotsL1.stats(),
      singleFlight: this.singleFlight.stats(),
      staleServed: this.staleServed.count,
      revalidacionesAcotadas: this.revalidations.count,
      rescuedFromStale: this.rescued.count,
      l2Healthy: this.l2.isHealthy(),
    };
  }
}
