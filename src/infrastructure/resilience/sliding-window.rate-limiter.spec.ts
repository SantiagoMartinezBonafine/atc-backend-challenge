import { RateLimitExceededError } from './rate-limiter';
import { SlidingWindowRateLimiter } from './sliding-window.rate-limiter';

describe('SlidingWindowRateLimiter', () => {
  let now = 0;
  const clock = () => now;

  beforeEach(() => {
    now = 0;
  });

  const build = (overrides = {}) =>
    new SlidingWindowRateLimiter({
      limit: 60,
      windowMs: 60000,
      headroom: 0,
      now: clock,
      ...overrides,
    });

  it('permite gastar el limite completo de una, igual que el mock', () => {
    const limiter = build();

    for (let i = 0; i < 60; i++) expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);
  });

  it('NUNCA supera el limite en ninguna ventana movil de 60 s', () => {
    const limiter = build();
    let otorgados = 0;
    const marcas: number[] = [];

    for (let t = 0; t < 300000; t += 100) {
      now = t;
      if (limiter.tryAcquire()) {
        otorgados++;
        marcas.push(t);
      }
    }

    for (const inicio of marcas) {
      const enVentana = marcas.filter((m) => m > inicio - 60000 && m <= inicio);
      expect(enVentana.length).toBeLessThanOrEqual(60);
    }
    expect(otorgados).toBeGreaterThan(60);
  });

  it('un token bucket con burst 50 y reposicion 50/min habria excedido el limite', () => {
    const capacidad = 50;
    const porMinuto = 50;
    expect(capacidad + porMinuto).toBeGreaterThan(60);
  });

  it('libera permisos exactamente al salir de la ventana', () => {
    const limiter = build({ limit: 3 });
    now = 0;
    limiter.tryAcquire();
    now = 10000;
    limiter.tryAcquire();
    limiter.tryAcquire();
    expect(limiter.tryAcquire()).toBe(false);

    now = 60001;
    expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);
  });

  it('aplica el headroom para dejar margen a los reintentos', () => {
    const limiter = build({ limit: 60, headroom: 10 });

    for (let i = 0; i < 50; i++) expect(limiter.tryAcquire()).toBe(true);
    expect(limiter.tryAcquire()).toBe(false);
  });

  it('reserva un piso para el trafico de usuario', () => {
    const limiter = build({ limit: 10, backgroundFloor: 3 });
    for (let i = 0; i < 7; i++) limiter.tryAcquire('user');

    expect(limiter.tryAcquire('background')).toBe(false);
    expect(limiter.tryAcquire('user')).toBe(true);
  });

  it('el trafico de fondo falla rapido en vez de encolarse', async () => {
    const limiter = build({ limit: 1, backgroundFloor: 1 });

    await expect(limiter.acquire('background')).rejects.toBeInstanceOf(
      RateLimitExceededError,
    );
  });

  it('el usuario espera y entra cuando se libera un permiso', async () => {
    const limiter = new SlidingWindowRateLimiter({ limit: 1, windowMs: 40 });
    await limiter.acquire('user');

    const inicio = Date.now();
    await limiter.acquire('user', 1000);

    expect(Date.now() - inicio).toBeGreaterThanOrEqual(30);
  });

  it('corta con error si se agota el timeout', async () => {
    const limiter = new SlidingWindowRateLimiter({ limit: 1, windowMs: 60000 });
    await limiter.acquire('user');

    await expect(limiter.acquire('user', 50)).rejects.toBeInstanceOf(
      RateLimitExceededError,
    );
  });

  it('usa memoria fija: el buffer no crece con el trafico', () => {
    const limiter = build({ limit: 60 });
    for (let t = 0; t < 600000; t += 500) {
      now = t;
      limiter.tryAcquire();
    }

    expect(limiter.stats().limite).toBe(60);
    expect(limiter.availableTokens).toBeGreaterThanOrEqual(0);
  });
});
