import { Controller, Get, Inject } from '@nestjs/common';

import { CACHE_PORT, CachePort } from '../../domain/ports/cache.port';
import { CacheInvalidator } from '../cache/cache-invalidator.service';
import { CachedAlquilaTuCanchaClient } from '../clients/cached-alquila-tu-cancha.client';
import { ResilientAlquilaTuCanchaClient } from '../clients/resilient-alquila-tu-cancha.client';
import { CacheWarmer } from '../warmup/cache-warmer.service';

@Controller()
export class HealthController {
  constructor(
    @Inject(CACHE_PORT) private readonly cache: CachePort,
    private readonly cachedClient: CachedAlquilaTuCanchaClient,
    private readonly resilientClient: ResilientAlquilaTuCanchaClient,
    private readonly invalidator: CacheInvalidator,
    private readonly warmer: CacheWarmer,
  ) {}

  @Get('health')
  health() {
    return { status: 'ok', cache: this.cache.isHealthy() ? 'up' : 'degraded' };
  }

  @Get('metrics')
  metrics() {
    const memory = process.memoryUsage();
    return {
      cache: this.cachedClient.stats(),
      upstream: this.resilientClient.stats(),
      invalidation: this.invalidator.stats(),
      warmup: this.warmer.stats(),
      memory: {
        rssMb: +(memory.rss / 1048576).toFixed(1),
        heapUsedMb: +(memory.heapUsed / 1048576).toFixed(1),
        heapTotalMb: +(memory.heapTotal / 1048576).toFixed(1),
      },
      uptimeSeconds: Math.round(process.uptime()),
    };
  }
}
