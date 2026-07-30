import { Club } from '../../domain/model/club';
import { Court } from '../../domain/model/court';
import { Slot } from '../../domain/model/slot';
import { AlquilaTuCanchaClient } from '../../domain/ports/aquila-tu-cancha.client';
import type { RequestPriority } from '../resilience/rate-limiter';

export interface PrioritizedAlquilaTuCanchaClient
  extends AlquilaTuCanchaClient {
  getClubs(placeId: string, priority?: RequestPriority): Promise<Club[]>;
  getCourts(clubId: number, priority?: RequestPriority): Promise<Court[]>;
  getAvailableSlots(
    clubId: number,
    courtId: number,
    date: Date,
    priority?: RequestPriority,
  ): Promise<Slot[]>;
}
