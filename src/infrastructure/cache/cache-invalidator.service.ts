import { Inject, Injectable, Logger } from '@nestjs/common';

import { ClubUpdatableField } from '../../domain/events/club-updated.event';
import { CourtUpdatableField } from '../../domain/events/court-updated.event';
import { AvailabilityCacheInvalidator } from '../../domain/ports/availability-cache.port';
import { CACHE_PORT, CachePort } from '../../domain/ports/cache.port';
import { CacheKeys } from './cache-keys';
import { InvalidationBus } from './invalidation.bus';

@Injectable()
export class CacheInvalidator implements AvailabilityCacheInvalidator {
  private readonly logger = new Logger(CacheInvalidator.name);
  private invalidatedKeys = 0;

  constructor(
    @Inject(CACHE_PORT) private readonly cache: CachePort,
    private readonly bus: InvalidationBus,
  ) {}

  async onBookingChanged(clubId: number, courtId: number): Promise<void> {
    const dates = await this.cache.indexMembers(
      CacheKeys.idxCourtDates(clubId, courtId),
    );
    if (dates.length > 0) {
      await this.cache.expire(
        dates.map((date) => CacheKeys.slots(clubId, courtId, date)),
      );
      this.invalidatedKeys += dates.length;
    }
    this.bus.publish({ kind: 'slots', clubId, courtId, dates });
    this.logger.log(
      `Reserva en club ${clubId} cancha ${courtId}: invalidadas ${dates.length} fechas`,
    );
  }

  async onClubUpdated(
    clubId: number,
    fields: ClubUpdatableField[],
  ): Promise<void> {
    if (!fields || fields.length === 0) {
      this.logger.debug(`club ${clubId} actualizado sin campos: no-op`);
      return;
    }

    const places = await this.cache.indexMembers(
      CacheKeys.idxClubPlaces(clubId),
    );
    if (places.length > 0) {
      await this.cache.expire(
        places.map((placeId) => CacheKeys.clubs(placeId)),
      );
      this.invalidatedKeys += places.length;
      for (const placeId of places) {
        this.bus.publish({ kind: 'clubs-list', placeId });
      }
    }

    if (!fields.includes('openhours' as ClubUpdatableField)) {
      this.logger.log(
        `club ${clubId}: cambio estatico (${fields.join(
          ',',
        )}), disponibilidad intacta`,
      );
      return;
    }

    const courtIds = await this.cache.indexMembers(
      CacheKeys.idxClubCourts(clubId),
    );
    await Promise.all(
      courtIds.map((courtId) => this.onBookingChanged(clubId, Number(courtId))),
    );
    this.logger.log(
      `club ${clubId}: cambio openhours, invalidadas ${courtIds.length} canchas`,
    );
  }

  async onCourtUpdated(
    clubId: number,
    courtId: number,
    fields: CourtUpdatableField[],
  ): Promise<void> {
    if (!fields || fields.length === 0) {
      this.logger.debug(`cancha ${courtId} actualizada sin campos: no-op`);
      return;
    }
    await this.cache.expire([CacheKeys.courts(clubId)]);
    this.invalidatedKeys++;
    this.bus.publish({ kind: 'courts', clubId });
    this.logger.log(
      `cancha ${courtId} del club ${clubId}: cambio estatico (${fields.join(
        ',',
      )})`,
    );
  }

  stats() {
    return { invalidatedKeys: this.invalidatedKeys };
  }
}
