import { Inject } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';

import { SlotAvailableEvent } from '../events/slot-cancelled.event';
import {
  AVAILABILITY_CACHE_INVALIDATOR,
  AvailabilityCacheInvalidator,
} from '../ports/availability-cache.port';

@EventsHandler(SlotAvailableEvent)
export class SlotAvailableHandler implements IEventHandler<SlotAvailableEvent> {
  constructor(
    @Inject(AVAILABILITY_CACHE_INVALIDATOR)
    private readonly invalidator: AvailabilityCacheInvalidator,
  ) {}

  handle(event: SlotAvailableEvent): void {
    void this.invalidator.onBookingChanged(event.clubId, event.courtId);
  }
}
