import { setWorldConstructor, World } from '@cucumber/cucumber';

import { AppConfig, buildConfig } from '../../src/config/configuration';
import { ClubWithAvailability } from '../../src/domain/commands/get-availaiblity.query';
import { GetAvailabilityHandler } from '../../src/domain/handlers/get-availability.handler';
import { Club } from '../../src/domain/model/club';
import { Court } from '../../src/domain/model/court';
import { Slot } from '../../src/domain/model/slot';
import { CacheInvalidator } from '../../src/infrastructure/cache/cache-invalidator.service';
import { InMemoryCacheAdapter } from '../../src/infrastructure/cache/in-memory-cache.adapter';
import { InvalidationBus } from '../../src/infrastructure/cache/invalidation.bus';
import { SoaSlotStore } from '../../src/infrastructure/cache/soa-slot-store';
import { CachedAlquilaTuCanchaClient } from '../../src/infrastructure/clients/cached-alquila-tu-cancha.client';
import { PrioritizedAlquilaTuCanchaClient } from '../../src/infrastructure/clients/prioritized-client';
import { ResilientAlquilaTuCanchaClient } from '../../src/infrastructure/clients/resilient-alquila-tu-cancha.client';
import { CircuitBreaker } from '../../src/infrastructure/resilience/circuit-breaker';
import { RateLimiter } from '../../src/infrastructure/resilience/rate-limiter';
import { SlidingWindowRateLimiter } from '../../src/infrastructure/resilience/sliding-window.rate-limiter';

export class FakeAtcApi implements PrioritizedAlquilaTuCanchaClient {
  clubesPorZona = new Map<string, Club[]>();
  canchasPorClub = new Map<number, Court[]>();
  turnosPorCancha = new Map<string, Slot[]>();
  canchasQueFallan = new Set<string>();
  caida = false;
  latenciaMs = 2;
  llamadas = { clubs: 0, courts: 0, slots: 0 };

  total(): number {
    return this.llamadas.clubs + this.llamadas.courts + this.llamadas.slots;
  }

  private async responder<T>(value: T): Promise<T> {
    if (this.caida) throw new Error('ECONNREFUSED: la API de ATC esta caida');
    if (this.latenciaMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.latenciaMs));
    }
    return value;
  }

  async getClubs(placeId: string): Promise<Club[]> {
    this.llamadas.clubs++;
    return this.responder(this.clubesPorZona.get(placeId) ?? []);
  }

  async getCourts(clubId: number): Promise<Court[]> {
    this.llamadas.courts++;
    return this.responder(this.canchasPorClub.get(clubId) ?? []);
  }

  async getAvailableSlots(clubId: number, courtId: number): Promise<Slot[]> {
    this.llamadas.slots++;
    if (this.canchasQueFallan.has(`${clubId}:${courtId}`)) {
      throw new Error(`la cancha ${courtId} no responde`);
    }
    return this.responder(
      this.turnosPorCancha.get(`${clubId}:${courtId}`) ?? [],
    );
  }
}

export class AtcWorld extends World {
  reloj = 1_700_000_000_000;
  api = new FakeAtcApi();
  config: AppConfig = buildConfig({} as NodeJS.ProcessEnv);
  cache!: InMemoryCacheAdapter;
  slotStore!: SoaSlotStore;
  limiter!: RateLimiter;
  breaker!: CircuitBreaker;
  cliente!: CachedAlquilaTuCanchaClient;
  handler!: GetAvailabilityHandler;
  invalidador!: CacheInvalidator;
  bus = new InvalidationBus();

  resultado: ClubWithAvailability[] = [];
  resultados: ClubWithAvailability[][] = [];
  error: Error | null = null;
  llamadasAlEmpezar = 0;

  construir(
    opciones: { capacity?: number; backgroundFloor?: number } = {},
  ): void {
    const now = () => this.reloj;
    this.config.l1 = { ...this.config.l1, enabled: false };
    this.config.warmup = { ...this.config.warmup, enabled: false };
    this.config.ttl = { ...this.config.ttl, revalidateTimeoutMs: 500 };

    this.cache = new InMemoryCacheAdapter(now);
    this.slotStore = new SoaSlotStore({ now });
    this.limiter = new SlidingWindowRateLimiter({
      limit: opciones.capacity ?? 100000,
      windowMs: 60000,
      headroom: 0,
      backgroundFloor: opciones.backgroundFloor ?? 0,
    });
    this.breaker = new CircuitBreaker(this.config.circuitBreaker);
    const resiliente = new ResilientAlquilaTuCanchaClient(
      this.api,
      this.limiter,
      this.breaker,
      { acquireTimeoutMs: 300 },
    );
    this.cliente = new CachedAlquilaTuCanchaClient(
      resiliente,
      this.cache,
      this.slotStore,
      this.config,
      this.bus,
    );
    this.handler = new GetAvailabilityHandler(
      this.cliente,
      this.config.concurrency,
    );
    this.invalidador = new CacheInvalidator(this.cache, this.bus);
  }

  avanzar(ms: number): void {
    this.reloj += ms;
  }
}

setWorldConstructor(AtcWorld);
