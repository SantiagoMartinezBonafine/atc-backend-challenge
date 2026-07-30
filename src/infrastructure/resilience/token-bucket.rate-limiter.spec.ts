import { RateLimitExceededError } from './rate-limiter';
import { TokenBucketRateLimiter } from './token-bucket.rate-limiter';

describe('TokenBucketRateLimiter', () => {
  let now = 0;
  const clock = () => now;

  beforeEach(() => {
    now = 0;
  });

  const build = (overrides = {}) =>
    new TokenBucketRateLimiter({
      capacity: 5,
      refillPerSecond: 1,
      now: clock,
      ...overrides,
    });

  it('arranca lleno y permite una rafaga hasta la capacidad', () => {
    const limiter = build();

    for (let i = 0; i < 5; i++) expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);
  });

  it('repone tokens de forma continua y no por ventana fija', () => {
    const limiter = build();
    for (let i = 0; i < 5; i++) limiter.tryAcquire();

    now += 2500;

    expect(Math.floor(limiter.availableTokens)).toBe(2);
  });

  it('nunca acumula mas tokens que la capacidad', () => {
    const limiter = build();
    now += 60_000;

    expect(limiter.availableTokens).toBe(5);
  });

  it('reserva un piso de tokens para el trafico de usuario', () => {
    const limiter = build({ capacity: 10, backgroundFloor: 8 });

    expect(limiter.tryAcquire('background')).toBe(true);
    expect(limiter.tryAcquire('background')).toBe(true);
    expect(limiter.tryAcquire('background')).toBe(false);
    expect(limiter.tryAcquire('user')).toBe(true);
  });

  it('el trafico de fondo falla rapido en vez de encolarse', async () => {
    const limiter = build({ capacity: 1, backgroundFloor: 1 });

    await expect(limiter.acquire('background')).rejects.toBeInstanceOf(
      RateLimitExceededError,
    );
  });

  it('el trafico de usuario espera y se resuelve cuando entra un token', async () => {
    const limiter = new TokenBucketRateLimiter({
      capacity: 1,
      refillPerSecond: 50,
    });
    await limiter.acquire('user');

    const start = Date.now();
    await limiter.acquire('user', 2000);

    expect(Date.now() - start).toBeLessThan(2000);
  });

  it('corta con error si se agota el timeout de espera', async () => {
    const limiter = new TokenBucketRateLimiter({
      capacity: 1,
      refillPerSecond: 0.001,
    });
    await limiter.acquire('user');

    await expect(limiter.acquire('user', 60)).rejects.toBeInstanceOf(
      RateLimitExceededError,
    );
  });

  it('expone metricas utiles para diagnosticar en produccion', () => {
    const limiter = build();
    limiter.tryAcquire();

    expect(limiter.stats()).toMatchObject({ limite: 5, otorgados: 1 });
  });
});
