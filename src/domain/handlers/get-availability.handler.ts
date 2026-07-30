import { Inject, Logger } from '@nestjs/common';
import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';

import {
  ClubWithAvailability,
  GetAvailabilityQuery,
} from '../commands/get-availaiblity.query';
import { Club } from '../model/club';
import { Court } from '../model/court';
import { Slot } from '../model/slot';
import {
  ALQUILA_TU_CANCHA_CLIENT,
  AlquilaTuCanchaClient,
} from '../ports/aquila-tu-cancha.client';
import { mapWithConcurrency } from '../../shared/concurrency';

export const AVAILABILITY_CONCURRENCY = 'AVAILABILITY_CONCURRENCY';

export interface AvailabilityConcurrency {
  clubs: number;
  courtsPerClub: number;
}

@QueryHandler(GetAvailabilityQuery)
export class GetAvailabilityHandler
  implements IQueryHandler<GetAvailabilityQuery>
{
  private readonly logger = new Logger(GetAvailabilityHandler.name);

  constructor(
    @Inject(ALQUILA_TU_CANCHA_CLIENT)
    private readonly alquilaTuCanchaClient: AlquilaTuCanchaClient,
    @Inject(AVAILABILITY_CONCURRENCY)
    private readonly concurrency: AvailabilityConcurrency = {
      clubs: 8,
      courtsPerClub: 16,
    },
  ) {}

  async execute(query: GetAvailabilityQuery): Promise<ClubWithAvailability[]> {
    const clubs = await this.safeGetClubs(query.placeId);
    if (clubs.length === 0) return [];

    return mapWithConcurrency(clubs, this.concurrency.clubs, async (club) => {
      const courts = await this.safeGetCourts(club.id);
      const available = await this.resolveCourts(club.id, courts, query.date);
      return { ...club, courts: available };
    });
  }

  private async safeGetClubs(placeId: string): Promise<Club[]> {
    try {
      return (await this.alquilaTuCanchaClient.getClubs(placeId)) ?? [];
    } catch (error) {
      this.logger.error(
        `Sin clubes para ${placeId}: ${(error as Error).message}`,
      );
      throw error;
    }
  }

  private async safeGetCourts(clubId: number): Promise<Court[]> {
    try {
      return (await this.alquilaTuCanchaClient.getCourts(clubId)) ?? [];
    } catch (error) {
      this.logger.warn(
        `No se pudieron obtener las canchas del club ${clubId}: ${
          (error as Error).message
        }`,
      );
      return [];
    }
  }

  private async resolveCourts(
    clubId: number,
    courts: Court[],
    date: Date,
  ): Promise<ClubWithAvailability['courts']> {
    if (courts.length === 0) return [];

    let prefetched: Map<number, Slot[]> | null = null;
    if (this.alquilaTuCanchaClient.prefetchAvailableSlots) {
      try {
        prefetched = await this.alquilaTuCanchaClient.prefetchAvailableSlots(
          clubId,
          courts.map((court) => court.id),
          date,
        );
      } catch (error) {
        this.logger.debug(
          `Lote de slots fallo para el club ${clubId}: ${
            (error as Error).message
          }`,
        );
      }
    }

    return mapWithConcurrency(
      courts,
      this.concurrency.courtsPerClub,
      async (court) => {
        const hit = prefetched?.get(court.id);
        if (hit) return { ...court, available: hit };
        try {
          const slots = await this.alquilaTuCanchaClient.getAvailableSlots(
            clubId,
            court.id,
            date,
          );
          return { ...court, available: slots ?? [] };
        } catch (error) {
          this.logger.warn(
            `Sin disponibilidad para club ${clubId} cancha ${court.id}: ${
              (error as Error).message
            }`,
          );
          return { ...court, available: [] };
        }
      },
    );
  }
}
