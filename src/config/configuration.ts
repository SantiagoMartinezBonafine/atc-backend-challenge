const num = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const bool = (value: string | undefined, fallback: boolean): boolean =>
  value === undefined ? fallback : value === 'true' || value === '1';

export const buildConfig = (env: NodeJS.ProcessEnv = process.env) => ({
  atcBaseUrl: env.ATC_BASE_URL ?? 'http://localhost:4000',
  httpTimeoutMs: num(env.ATC_HTTP_TIMEOUT_MS, 8000),

  redis: {
    enabled: bool(env.REDIS_ENABLED, true),
    url: env.REDIS_URL ?? 'redis://localhost:6379',
  },

  rateLimit: {
    limit: num(env.RATE_LIMIT_LIMIT, 60),
    windowMs: num(env.RATE_LIMIT_WINDOW_MS, 60000),
    headroom: num(env.RATE_LIMIT_HEADROOM, 5),
    backgroundFloor: num(env.RATE_LIMIT_BACKGROUND_FLOOR, 10),
    acquireTimeoutMs: num(env.RATE_LIMIT_ACQUIRE_TIMEOUT_MS, 8000),
  },

  circuitBreaker: {
    failureThreshold: num(env.CB_FAILURE_THRESHOLD, 5),
    openDurationMs: num(env.CB_OPEN_DURATION_MS, 10000),
    successThreshold: num(env.CB_SUCCESS_THRESHOLD, 2),
  },

  ttl: {
    clubsSoftMs: num(env.TTL_CLUBS_SOFT_MS, 30 * 60 * 1000),
    clubsHardMs: num(env.TTL_CLUBS_HARD_MS, 24 * 60 * 60 * 1000),
    courtsSoftMs: num(env.TTL_COURTS_SOFT_MS, 30 * 60 * 1000),
    courtsHardMs: num(env.TTL_COURTS_HARD_MS, 24 * 60 * 60 * 1000),
    slotsSoftMs: num(env.TTL_SLOTS_SOFT_MS, 10 * 60 * 1000),
    slotsHardMs: num(env.TTL_SLOTS_HARD_MS, 12 * 60 * 60 * 1000),
    indexMs: num(env.TTL_INDEX_MS, 24 * 60 * 60 * 1000),
    revalidateTimeoutMs: num(env.TTL_REVALIDATE_TIMEOUT_MS, 1200),
  },

  l1: {
    enabled: bool(env.L1_ENABLED, true),
    slotsMaxBytes: num(env.L1_SLOTS_MAX_BYTES, 64 * 1024 * 1024),
    entitiesMaxEntries: num(env.L1_ENTITIES_MAX_ENTRIES, 5000),
    softTtlMs: num(env.L1_SOFT_TTL_MS, 60 * 1000),
    hardTtlMs: num(env.L1_HARD_TTL_MS, 5 * 60 * 1000),
  },

  concurrency: {
    courtsPerClub: num(env.CONCURRENCY_COURTS, 16),
    clubs: num(env.CONCURRENCY_CLUBS, 8),
  },

  warmup: {
    enabled: bool(env.WARMUP_ENABLED, true),
    horizonDays: num(env.WARMUP_HORIZON_DAYS, 7),
    intervalMs: num(env.WARMUP_INTERVAL_MS, 15000),
    batchSize: num(env.WARMUP_BATCH_SIZE, 5),
    placeIds: (env.WARMUP_PLACE_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
});

export type AppConfig = ReturnType<typeof buildConfig>;
export const APP_CONFIG = 'APP_CONFIG';
