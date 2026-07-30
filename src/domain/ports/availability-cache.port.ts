import { ClubUpdatableField } from '../events/club-updated.event';
import { CourtUpdatableField } from '../events/court-updated.event';

export const AVAILABILITY_CACHE_INVALIDATOR = 'AVAILABILITY_CACHE_INVALIDATOR';

export interface AvailabilityCacheInvalidator {
  onBookingChanged(clubId: number, courtId: number): Promise<void>;
  onClubUpdated(clubId: number, fields: ClubUpdatableField[]): Promise<void>;
  onCourtUpdated(
    clubId: number,
    courtId: number,
    fields: CourtUpdatableField[],
  ): Promise<void>;
}
