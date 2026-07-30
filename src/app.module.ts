import { HttpModule } from '@nestjs/axios';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CqrsModule } from '@nestjs/cqrs';

import { APP_CONFIG, AppConfig, buildConfig } from './config/configuration';
import { ClubUpdatedHandler } from './domain/handlers/club-updated.handler';
import { CourtUpdatedHandler } from './domain/handlers/court-updated.handler';
import {
  AVAILABILITY_CONCURRENCY,
  GetAvailabilityHandler,
} from './domain/handlers/get-availability.handler';
import { SlotAvailableHandler } from './domain/handlers/slot-available.handler';
import { SlotBookedHandler } from './domain/handlers/slot-booked.handler';
import { AVAILABILITY_CACHE_INVALIDATOR } from './domain/ports/availability-cache.port';
import { ALQUILA_TU_CANCHA_CLIENT } from './domain/ports/aquila-tu-cancha.client';
import { CACHE_PORT, CachePort } from './domain/ports/cache.port';
import { CacheInvalidator } from './infrastructure/cache/cache-invalidator.service';
import { InMemoryCacheAdapter } from './infrastructure/cache/in-memory-cache.adapter';
import { InvalidationBus } from './infrastructure/cache/invalidation.bus';
import { RedisCacheAdapter } from './infrastructure/cache/redis-cache.adapter';
import { SoaSlotStore } from './infrastructure/cache/soa-slot-store';
import { CachedAlquilaTuCanchaClient } from './infrastructure/clients/cached-alquila-tu-cancha.client';
import { HTTPAlquilaTuCanchaClient } from './infrastructure/clients/http-alquila-tu-cancha.client';
import { ResilientAlquilaTuCanchaClient } from './infrastructure/clients/resilient-alquila-tu-cancha.client';
import { EventsController } from './infrastructure/controllers/events.controller';
import { HealthController } from './infrastructure/controllers/health.controller';
import { SearchController } from './infrastructure/controllers/search.controller';
import { CircuitBreaker } from './infrastructure/resilience/circuit-breaker';
import { CacheWarmer } from './infrastructure/warmup/cache-warmer.service';
import {
  RATE_LIMITER,
  RateLimiter,
} from './infrastructure/resilience/rate-limiter';
import { SlidingWindowRateLimiter } from './infrastructure/resilience/sliding-window.rate-limiter';

@Module({
  imports: [HttpModule, CqrsModule, ConfigModule.forRoot()],
  controllers: [SearchController, EventsController, HealthController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => buildConfig() },

    {
      provide: CACHE_PORT,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): CachePort =>
        config.redis.enabled
          ? new RedisCacheAdapter({ url: config.redis.url })
          : new InMemoryCacheAdapter(),
    },

    {
      provide: InvalidationBus,
      inject: [CACHE_PORT],
      useFactory: (cache: CachePort): InvalidationBus => {
        const bus = new InvalidationBus();
        if (cache instanceof RedisCacheAdapter) {
          bus.attach(cache.raw, cache.raw.duplicate());
        }
        return bus;
      },
    },

    {
      provide: SoaSlotStore,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new SoaSlotStore({ maxBytes: config.l1.slotsMaxBytes }),
    },

    {
      provide: RATE_LIMITER,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new SlidingWindowRateLimiter({
          limit: config.rateLimit.limit,
          windowMs: config.rateLimit.windowMs,
          headroom: config.rateLimit.headroom,
          backgroundFloor: config.rateLimit.backgroundFloor,
        }),
    },

    {
      provide: CircuitBreaker,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) =>
        new CircuitBreaker(config.circuitBreaker),
    },

    HTTPAlquilaTuCanchaClient,

    {
      provide: ResilientAlquilaTuCanchaClient,
      inject: [
        HTTPAlquilaTuCanchaClient,
        RATE_LIMITER,
        CircuitBreaker,
        APP_CONFIG,
      ],
      useFactory: (
        http: HTTPAlquilaTuCanchaClient,
        limiter: RateLimiter,
        breaker: CircuitBreaker,
        config: AppConfig,
      ) =>
        new ResilientAlquilaTuCanchaClient(http, limiter, breaker, {
          acquireTimeoutMs: config.rateLimit.acquireTimeoutMs,
        }),
    },

    {
      provide: CachedAlquilaTuCanchaClient,
      inject: [
        ResilientAlquilaTuCanchaClient,
        CACHE_PORT,
        SoaSlotStore,
        APP_CONFIG,
        InvalidationBus,
      ],
      useFactory: (
        upstream: ResilientAlquilaTuCanchaClient,
        cache: CachePort,
        slots: SoaSlotStore,
        config: AppConfig,
        bus: InvalidationBus,
      ) => new CachedAlquilaTuCanchaClient(upstream, cache, slots, config, bus),
    },

    {
      provide: ALQUILA_TU_CANCHA_CLIENT,
      useExisting: CachedAlquilaTuCanchaClient,
    },

    CacheInvalidator,
    { provide: AVAILABILITY_CACHE_INVALIDATOR, useExisting: CacheInvalidator },

    {
      provide: AVAILABILITY_CONCURRENCY,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig) => config.concurrency,
    },

    CacheWarmer,

    GetAvailabilityHandler,
    ClubUpdatedHandler,
    CourtUpdatedHandler,
    SlotBookedHandler,
    SlotAvailableHandler,
  ],
})
export class AppModule {}
