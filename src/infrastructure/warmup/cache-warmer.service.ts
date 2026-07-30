import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';

import { APP_CONFIG, AppConfig } from '../../config/configuration';
import { CACHE_PORT, CachePort } from '../../domain/ports/cache.port';
import { CacheKeys, toDateKey } from '../cache/cache-keys';
import { CachedAlquilaTuCanchaClient } from '../clients/cached-alquila-tu-cancha.client';

@Injectable()
export class CacheWarmer implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CacheWarmer.name);
  private timer: NodeJS.Timeout | null = null;
  private cursor = 0;
  private refreshed = 0;
  private skipped = 0;
  private running = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CACHE_PORT) private readonly cache: CachePort,
    private readonly client: CachedAlquilaTuCanchaClient,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.warmup.enabled) {
      this.logger.log('Warm-up deshabilitado');
      return;
    }
    void this.tick();
    this.timer = setInterval(
      () => void this.tick(),
      this.config.warmup.intervalMs,
    );
    if (typeof this.timer.unref === 'function') this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private horizon(): Date[] {
    const ahora = new Date();
    const hoyLocal = Date.UTC(
      ahora.getFullYear(),
      ahora.getMonth(),
      ahora.getDate(),
    );
    const days: Date[] = [];
    for (let i = 0; i < this.config.warmup.horizonDays; i++) {
      days.push(new Date(hoyLocal + i * 86400000));
    }
    return days;
  }

  private async knownPlaces(): Promise<string[]> {
    const configured = this.config.warmup.placeIds;
    const discovered = await this.cache.indexMembers(CacheKeys.idxPlaces());
    return Array.from(new Set([...configured, ...discovered]));
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const places = await this.knownPlaces();
      if (places.length === 0) return;

      const dias = this.horizon();
      const targets: Array<() => Promise<unknown>> = [];
      for (const placeId of places) {
        const clubs = await this.client
          .getClubs(placeId, 'background')
          .catch(() => []);
        for (const club of clubs) {
          const courts = await this.client
            .getCourts(club.id, 'background')
            .catch(() => []);
          for (const court of courts) {
            for (const date of dias) {
              targets.push(() =>
                this.client.getAvailableSlots(
                  club.id,
                  court.id,
                  date,
                  'background',
                ),
              );
            }
          }
        }
      }
      if (targets.length === 0) return;

      const batch: Array<Promise<unknown>> = [];
      for (let i = 0; i < this.config.warmup.batchSize; i++) {
        const task = targets[this.cursor % targets.length];
        this.cursor++;
        batch.push(
          task().then(
            () => this.refreshed++,
            () => this.skipped++,
          ),
        );
      }
      await Promise.all(batch);
    } catch (error) {
      this.logger.debug(`tick de warm-up fallo: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  stats() {
    return {
      refreshed: this.refreshed,
      skipped: this.skipped,
      cursor: this.cursor,
      horizonDays: this.config.warmup.horizonDays,
      today: toDateKey(new Date()),
    };
  }
}
