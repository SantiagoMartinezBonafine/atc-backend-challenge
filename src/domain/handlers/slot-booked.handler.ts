import { Inject } from '@nestjs/common';
import { EventsHandler, IEventHandler } from '@nestjs/cqrs';

import { SlotBookedEvent } from '../events/slot-booked.event';
import {
  AVAILABILITY_CACHE_INVALIDATOR,
  AvailabilityCacheInvalidator,
} from '../ports/availability-cache.port';

@EventsHandler(SlotBookedEvent)
export class SlotBookedHandler implements IEventHandler<SlotBookedEvent> {
  constructor(
    @Inject(AVAILABILITY_CACHE_INVALIDATOR)
    private readonly invalidator: AvailabilityCacheInvalidator,
  ) {}

  handle(event: SlotBookedEvent): void {
    void this.invalidator.onBookingChanged(event.clubId, event.courtId);
  }
}
