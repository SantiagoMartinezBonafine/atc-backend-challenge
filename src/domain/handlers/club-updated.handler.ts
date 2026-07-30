import { Inject, Logger } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';

import { ClubUpdatedEvent } from '../events/club-updated.event';
import {
  AVAILABILITY_CACHE_INVALIDATOR,
  AvailabilityCacheInvalidator,
} from '../ports/availability-cache.port';

@EventsHandler(ClubUpdatedEvent)
export class ClubUpdatedHandler implements IEventHandler<ClubUpdatedEvent> {
  private readonly logger = new Logger(ClubUpdatedHandler.name);

  constructor(
    @Inject(AVAILABILITY_CACHE_INVALIDATOR)
    private readonly invalidator: AvailabilityCacheInvalidator,
  ) {}

  handle(event: ClubUpdatedEvent): void {
    this.logger.debug(
      `Club ${event.clubId} actualizado: [${event.fields.join(', ')}]`,
    );
    void this.invalidator.onClubUpdated(event.clubId, event.fields);
  }
}
