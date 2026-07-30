import assert from 'node:assert/strict';

import { EntityL1Cache } from '../src/infrastructure/cache/entity-l1.cache.ts';
import { SoaSlotStore } from '../src/infrastructure/cache/soa-slot-store.ts';
import { CircuitBreaker } from '../src/infrastructure/resilience/circuit-breaker.ts';
import { SingleFlight } from '../src/infrastructure/resilience/single-flight.ts';
import { SlidingWindowRateLimiter } from '../src/infrastructure/resilience/sliding-window.rate-limiter.ts';
import { mapWithConcurrency } from '../src/shared/concurrency.ts';

let ok = 0;
const fallas = [];
const test = async (nombre, fn) => {
  try {
    await fn();
    ok++;
  } catch (error) {
    fallas.push(`${nombre}: ${error.message}`);
  }
};

const slot = (i, date = '2022-08-25') => ({
  price: 8000 + i,
  duration: 60,
  datetime: `${date} ${String(8 + (i % 14)).padStart(2, '0')}:00:00`,
  start: `${String(8 + (i % 14)).padStart(2, '0')}:00`,
  end: `${String(9 + (i % 14)).padStart(2, '0')}:00`,
  _priority: i % 3,
});

await test('SoA: round-trip exacto para n raros', () => {
  for (const n of [0, 1, 2, 3, 5, 7, 13, 49, 128]) {
    const store = new SoaSlotStore();
    const slots = Array.from({ length: n }, (_, i) => slot(i));
    store.set('k', slots, 10000, 10000);
    assert.deepEqual(store.get('k').slots, slots, `n=${n}`);
  }
});

await test('SoA: ids de mas de 16 bits no se truncan', () => {
  const store = new SoaSlotStore({ maxDictSize: 500000 });
  const slots = Array.from({ length: 70000 }, (_, i) => ({
    price: i,
    duration: 60,
    datetime: `d-${i}`,
    start: `s-${i}`,
    end: `e-${i}`,
    _priority: 0,
  }));
  store.set('k', slots, 10000, 10000);
  const leidos = store.get('k').slots;
  for (const i of [0, 65535, 65536, 69999]) {
    assert.equal(leidos[i].start, `s-${i}`);
    assert.equal(leidos[i].end, `e-${i}`);
  }
});

await test('SoA: contabilidad de bytes exacta bajo fuzz de 20.000 operaciones', () => {
  let t = 0;
  const store = new SoaSlotStore({ now: () => t, maxBytes: 200000 });
  const vivas = new Map();
  for (let i = 0; i < 20000; i++) {
    t += 7;
    const key = `k${i % 300}`;
    const r = Math.random();
    if (r < 0.6) {
      const n = 1 + ((i * 7) % 30);
      store.set(key, Array.from({ length: n }, (_, j) => slot(j)), 1e9, 1e9);
      vivas.set(key, n);
    } else if (r < 0.9) {
      store.get(key);
    } else {
      if (store.delete(key)) vivas.delete(key);
    }
  }
  const stats = store.stats();
  assert.ok(stats.usedBytes >= 0, 'usedBytes negativo');
  assert.ok(stats.usedBytes <= stats.maxBytes, 'presupuesto excedido');
  assert.equal(stats.entries <= 300, true);
});

await test('SoA: compactar el diccionario no corrompe los datos vivos', () => {
  const store = new SoaSlotStore({ maxDictSize: 40 });
  const vivo = [slot(1, '2022-09-01'), slot(2, '2022-09-01')];
  store.set('vivo', vivo, 1e9, 1e9);
  for (let d = 1; d <= 60; d++) {
    const date = `2023-${String((d % 12) + 1).padStart(2, '0')}-${String((d % 28) + 1).padStart(2, '0')}`;
    store.set(`tmp${d}`, [slot(3, date)], 1, 1);
    store.delete(`tmp${d}`);
  }
  assert.deepEqual(store.get('vivo').slots, vivo);
});

await test('RateLimiter: nunca supera el limite en NINGUNA ventana movil', () => {
  let t = 0;
  const limiter = new SlidingWindowRateLimiter({
    limit: 60,
    windowMs: 60000,
    headroom: 0,
    now: () => t,
  });
  const marcas = [];
  for (t = 0; t < 600000; t += 50) {
    if (limiter.tryAcquire()) marcas.push(t);
  }
  assert.ok(marcas.length > 500, 'otorgo demasiado poco');
  for (const inicio of marcas) {
    const enVentana = marcas.filter((m) => m > inicio - 60000 && m <= inicio);
    assert.ok(enVentana.length <= 60, `ventana con ${enVentana.length} permisos`);
  }
});

await test('RateLimiter: buffer circular consistente bajo fuzz', () => {
  let t = 0;
  for (const limit of [1, 2, 3, 5, 60]) {
    const limiter = new SlidingWindowRateLimiter({
      limit,
      windowMs: 1000,
      headroom: 0,
      now: () => t,
    });
    for (let i = 0; i < 20000; i++) {
      t += Math.random() < 0.5 ? 1 : 200;
      limiter.tryAcquire();
      const libres = limiter.availableTokens;
      assert.ok(libres >= 0 && libres <= limit, `libres=${libres} limit=${limit}`);
    }
  }
});

await test('RateLimiter: la cola tiene tope y no fuga', async () => {
  const limiter = new SlidingWindowRateLimiter({
    limit: 1,
    windowMs: 60000,
    headroom: 0,
    maxQueue: 10,
  });
  await limiter.acquire('user');
  const esperas = Array.from({ length: 50 }, () =>
    limiter.acquire('user', 30).catch((e) => e.message),
  );
  const mensajes = await Promise.all(esperas);
  assert.ok(
    mensajes.filter((m) => m === 'cola de espera saturada').length >= 39,
    'no aplico backpressure',
  );
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(limiter.stats().encolados, 0, 'quedaron esperas colgadas');
});

await test('SingleFlight: 500 concurrentes = 1 ejecucion', async () => {
  const flight = new SingleFlight();
  let ejecuciones = 0;
  const factory = async () => {
    ejecuciones++;
    await new Promise((r) => setTimeout(r, 10));
    return 'v';
  };
  const res = await Promise.all(
    Array.from({ length: 500 }, () => flight.run('k', factory)),
  );
  assert.equal(ejecuciones, 1);
  assert.equal(res.every((v) => v === 'v'), true);
  assert.equal(flight.size, 0);
});

await test('CircuitBreaker: en half-open deja pasar una sola sonda', async () => {
  let t = 0;
  const breaker = new CircuitBreaker({
    failureThreshold: 2,
    openDurationMs: 100,
    successThreshold: 1,
    now: () => t,
  });
  const boom = async () => {
    throw new Error('x');
  };
  await breaker.execute(boom).catch(() => {});
  await breaker.execute(boom).catch(() => {});
  assert.equal(breaker.stats().state, 'open');

  t += 100;
  let concurrentes = 0;
  const lenta = async () => {
    concurrentes++;
    await new Promise((r) => setTimeout(r, 20));
    return 'ok';
  };
  const intentos = await Promise.all(
    Array.from({ length: 10 }, () => breaker.execute(lenta).catch(() => 'rechazada')),
  );
  assert.equal(concurrentes, 1, `pasaron ${concurrentes} sondas`);
  assert.equal(intentos.filter((r) => r === 'rechazada').length, 9);
});

await test('CircuitBreaker: stats() no muta el estado', () => {
  let t = 0;
  const breaker = new CircuitBreaker({
    failureThreshold: 1,
    openDurationMs: 100,
    successThreshold: 1,
    now: () => t,
  });
  breaker.onFailure();
  t += 1000;
  assert.equal(breaker.stats().state, 'open', 'stats transiciono el estado');
});

await test('mapWithConcurrency: aborta a los demas workers al primer error', async () => {
  let arrancados = 0;
  await mapWithConcurrency(Array.from({ length: 200 }), 5, async (_, i) => {
    arrancados++;
    await new Promise((r) => setTimeout(r, 1));
    if (i === 2) throw new Error('boom');
  }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(arrancados < 30, `siguieron arrancando tareas: ${arrancados}`);
});

await test('mapWithConcurrency: preserva orden y respeta el limite', async () => {
  let enVuelo = 0;
  let pico = 0;
  const res = await mapWithConcurrency([50, 5, 30, 1, 20], 2, async (ms, i) => {
    enVuelo++;
    pico = Math.max(pico, enVuelo);
    await new Promise((r) => setTimeout(r, ms));
    enVuelo--;
    return i;
  });
  assert.deepEqual(res, [0, 1, 2, 3, 4]);
  assert.ok(pico <= 2, `pico=${pico}`);
});

await test('EntityL1Cache: LRU + soft/hard TTL', () => {
  let t = 0;
  const cache = new EntityL1Cache(2, () => t);
  cache.set('a', 1, 100, 1000);
  cache.set('b', 2, 100, 1000);
  cache.get('a');
  cache.set('c', 3, 100, 1000);
  assert.ok(cache.get('a'));
  assert.equal(cache.get('b'), null);
  t = 150;
  assert.equal(cache.get('a').isStale, true);
  t = 1001;
  assert.equal(cache.get('a'), null);
});

console.log(`\n  ${ok} verificaciones OK`);
if (fallas.length) {
  console.log(`  ${fallas.length} FALLAS:`);
  for (const f of fallas) console.log(`    - ${f}`);
  process.exit(1);
}
console.log('  Sin fallas.\n');
