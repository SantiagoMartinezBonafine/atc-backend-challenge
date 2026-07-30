import { AppConfig, buildConfig } from '../../config/configuration';
import { Club } from '../../domain/model/club';
import { Court } from '../../domain/model/court';
import { Slot } from '../../domain/model/slot';
import { InMemoryCacheAdapter } from '../cache/in-memory-cache.adapter';
import { InvalidationBus } from '../cache/invalidation.bus';
import { SoaSlotStore } from '../cache/soa-slot-store';
import { CachedAlquilaTuCanchaClient } from './cached-alquila-tu-cancha.client';
import { PrioritizedAlquilaTuCanchaClient } from './prioritized-client';

const FECHA = new Date('2022-08-25T00:00:00.000Z');

const unSlot = (price = 100): Slot => ({
  price,
  duration: 60,
  datetime: '2022-08-25 10:00:00',
  start: '10:00',
  end: '11:00',
  _priority: 1,
});

class FakeUpstream implements PrioritizedAlquilaTuCanchaClient {
  clubs: Club[] = [{ id: 1 }];
  courts: Court[] = [{ id: 10 }, { id: 11 }];
  slots: Slot[] = [unSlot()];
  calls = { clubs: 0, courts: 0, slots: 0 };
  falla = false;
  demoraMs = 0;

  private async responder<T>(value: T): Promise<T> {
    if (this.falla) throw new Error('upstream caido');
    if (this.demoraMs) await new Promise((r) => setTimeout(r, this.demoraMs));
    return value;
  }

  async getClubs(): Promise<Club[]> {
    this.calls.clubs++;
    return this.responder(this.clubs);
  }
  async getCourts(): Promise<Court[]> {
    this.calls.courts++;
    return this.responder(this.courts);
  }
  async getAvailableSlots(): Promise<Slot[]> {
    this.calls.slots++;
    return this.responder(this.slots);
  }
}

describe('CachedAlquilaTuCanchaClient', () => {
  let now = 1_000_000;
  const clock = () => now;
  let upstream: FakeUpstream;
  let l2: InMemoryCacheAdapter;
  let client: CachedAlquilaTuCanchaClient;
  let config: AppConfig;

  const construir = (overrides: Partial<AppConfig['ttl']> = {}) => {
    config = buildConfig({} as NodeJS.ProcessEnv);
    config.ttl = { ...config.ttl, ...overrides };
    config.l1 = { ...config.l1, enabled: false };
    upstream = new FakeUpstream();
    l2 = new InMemoryCacheAdapter(clock);
    client = new CachedAlquilaTuCanchaClient(
      upstream,
      l2,
      new SoaSlotStore({ now: clock }),
      config,
      new InvalidationBus(),
    );
  };

  beforeEach(() => {
    now = 1_000_000;
    construir();
  });

  it('la primera lectura va al upstream y la segunda sale de cache', async () => {
    await client.getClubs('p');
    await client.getClubs('p');

    expect(upstream.calls.clubs).toBe(1);
  });

  it('cachea canchas y slots por separado', async () => {
    await client.getCourts(1);
    await client.getCourts(1);
    await client.getAvailableSlots(1, 10, FECHA);
    await client.getAvailableSlots(1, 10, FECHA);

    expect(upstream.calls.courts).toBe(1);
    expect(upstream.calls.slots).toBe(1);
  });

  it('distingue por fecha: cada dia es una clave distinta', async () => {
    await client.getAvailableSlots(1, 10, FECHA);
    await client.getAvailableSlots(1, 10, new Date('2022-08-26T00:00:00.000Z'));

    expect(upstream.calls.slots).toBe(2);
  });

  it('colapsa 100 lecturas concurrentes en frio en UNA sola llamada al upstream', async () => {
    upstream.demoraMs = 20;

    await Promise.all(
      Array.from({ length: 100 }, () => client.getAvailableSlots(1, 10, FECHA)),
    );

    expect(upstream.calls.slots).toBe(1);
  });

  it('stale-while-revalidate: responde al toque con el valor viejo', async () => {
    construir({ slotsSoftMs: 1000, slotsHardMs: 100000 });
    await client.getAvailableSlots(1, 10, FECHA);
    upstream.slots = [unSlot(999)];
    now += 2000;

    const respuesta = await client.getAvailableSlots(1, 10, FECHA);

    expect(respuesta[0].price).toBe(100);
    await new Promise((r) => setImmediate(r));
    expect(upstream.calls.slots).toBe(2);
  });

  it('tras un evento revalida contra el upstream y devuelve el dato NUEVO', async () => {
    construir();
    await client.getAvailableSlots(1, 10, FECHA);
    upstream.slots = [unSlot(777)];

    await l2.expire([`atc:v1:slots:1:10:2022-08-25`]);
    const respuesta = await client.getAvailableSlots(1, 10, FECHA);

    expect(respuesta[0].price).toBe(777);
    expect(upstream.calls.slots).toBe(2);
  });

  it('si la revalidacion tarda de mas, responde con el valor viejo sin esperarla', async () => {
    construir();
    config.ttl.revalidateTimeoutMs = 30;
    await client.getAvailableSlots(1, 10, FECHA);
    upstream.slots = [unSlot(777)];
    upstream.demoraMs = 300;

    await l2.expire([`atc:v1:slots:1:10:2022-08-25`]);
    const inicio = Date.now();
    const respuesta = await client.getAvailableSlots(1, 10, FECHA);

    expect(respuesta[0].price).toBe(100);
    expect(Date.now() - inicio).toBeLessThan(250);
  });

  it('si la revalidacion falla, responde con el valor viejo', async () => {
    construir();
    await client.getAvailableSlots(1, 10, FECHA);
    upstream.falla = true;

    await l2.expire([`atc:v1:slots:1:10:2022-08-25`]);

    await expect(client.getAvailableSlots(1, 10, FECHA)).resolves.toEqual([
      unSlot(),
    ]);
  });

  it('cuando el upstream se cae devuelve el ultimo valor conocido en vez de fallar', async () => {
    construir({ slotsSoftMs: 1, slotsHardMs: 100000 });
    await client.getAvailableSlots(1, 10, FECHA);
    upstream.falla = true;
    now += 10;

    await expect(client.getAvailableSlots(1, 10, FECHA)).resolves.toEqual([
      unSlot(),
    ]);
  });

  it('si el upstream se cae y no hay nada cacheado, propaga el error', async () => {
    upstream.falla = true;

    await expect(client.getAvailableSlots(1, 10, FECHA)).rejects.toThrow(
      'upstream caido',
    );
  });

  it('prefetchAvailableSlots resuelve de cache lo que hay y omite lo que falta', async () => {
    await client.getAvailableSlots(1, 10, FECHA);

    const lote = await client.prefetchAvailableSlots(1, [10, 11], FECHA);

    expect(lote.get(10)).toEqual([unSlot()]);
    expect(lote.has(11)).toBe(false);
  });

  it('mantiene los indices inversos que despues usa la invalidacion', async () => {
    await client.getClubs('p');
    await client.getCourts(1);
    await client.getAvailableSlots(1, 10, FECHA);

    expect(await l2.indexMembers('atc:v1:idx:place-clubs:p')).toEqual(['1']);
    expect(await l2.indexMembers('atc:v1:idx:club-courts:1')).toEqual([
      '10',
      '11',
    ]);
    expect(await l2.indexMembers('atc:v1:idx:court-dates:1:10')).toEqual([
      '2022-08-25',
    ]);
    expect(await l2.indexMembers('atc:v1:idx:club-places:1')).toEqual(['p']);
  });

  it('el L1 evita incluso el viaje a Redis', async () => {
    config.l1 = { ...config.l1, enabled: true };
    await client.getAvailableSlots(1, 10, FECHA);
    const spy = jest.spyOn(l2, 'get');

    await client.getAvailableSlots(1, 10, FECHA);

    expect(spy).not.toHaveBeenCalled();
  });
});
