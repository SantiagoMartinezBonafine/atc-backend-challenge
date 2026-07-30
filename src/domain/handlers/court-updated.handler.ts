import { Inject } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';

import { CourtUpdatedEvent } from '../events/court-updated.event';
import {
  AVAILABILITY_CACHE_INVALIDATOR,
  AvailabilityCacheInvalidator,
} from '../ports/availability-cache.port';

@EventsHandler(CourtUpdatedEvent)
export class CourtUpdatedHandler implements IEventHandler<CourtUpdatedEvent> {
  constructor(
    @Inject(AVAILABILITY_CACHE_INVALIDATOR)
    private readonly invalidator: AvailabilityCacheInvalidator,
  ) {}

  handle(event: CourtUpdatedEvent): void {
    void this.invalidator.onCourtUpdated(
      event.clubId,
      event.courtId,
      event.fields,
    );
  }
}
