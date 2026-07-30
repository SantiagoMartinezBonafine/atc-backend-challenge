import { GetAvailabilityQuery } from '../commands/get-availaiblity.query';
import { Club } from '../model/club';
import { Court } from '../model/court';
import { Slot } from '../model/slot';
import { AlquilaTuCanchaClient } from '../ports/aquila-tu-cancha.client';
import { GetAvailabilityHandler } from './get-availability.handler';

const dateKey = (date: Date) => date.toISOString().slice(0, 10);

class FakeAlquilaTuCanchaClient implements AlquilaTuCanchaClient {
  clubs: Record<string, Club[]> = {};
  courts: Record<string, Court[]> = {};
  slots: Record<string, Slot[]> = {};
  delayMs = 0;
  failCourts = new Set<number>();
  failClubs = false;
  failSlots = new Set<string>();
  calls = { clubs: 0, courts: 0, slots: 0 };
  inFlight = 0;
  peakInFlight = 0;

  private async simulate<T>(value: T): Promise<T> {
    this.inFlight++;
    this.peakInFlight = Math.max(this.peakInFlight, this.inFlight);
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    this.inFlight--;
    return value;
  }

  async getClubs(placeId: string): Promise<Club[]> {
    this.calls.clubs++;
    if (this.failClubs) throw new Error('clubs caido');
    return this.simulate(this.clubs[placeId] ?? []);
  }

  async getCourts(clubId: number): Promise<Court[]> {
    this.calls.courts++;
    if (this.failCourts.has(clubId)) throw new Error('courts caido');
    return this.simulate(this.courts[String(clubId)] ?? []);
  }

  async getAvailableSlots(
    clubId: number,
    courtId: number,
    date: Date,
  ): Promise<Slot[]> {
    this.calls.slots++;
    const key = `${clubId}_${courtId}_${dateKey(date)}`;
    if (this.failSlots.has(key)) throw new Error('slots caido');
    return this.simulate(this.slots[key] ?? []);
  }
}

describe('GetAvailabilityHandler', () => {
  let handler: GetAvailabilityHandler;
  let client: FakeAlquilaTuCanchaClient;

  beforeEach(() => {
    client = new FakeAlquilaTuCanchaClient();
    handler = new GetAvailabilityHandler(client, {
      clubs: 8,
      courtsPerClub: 16,
    });
  });

  it('devuelve la disponibilidad', async () => {
    client.clubs = { '123': [{ id: 1 }] };
    client.courts = { '1': [{ id: 1 }] };
    client.slots = { '1_1_2022-12-05': [] };

    const response = await handler.execute(
      new GetAvailabilityQuery('123', new Date('2022-12-05T00:00:00.000Z')),
    );

    expect(response).toEqual([{ id: 1, courts: [{ id: 1, available: [] }] }]);
  });

  it('conserva todos los atributos del club y de la cancha', async () => {
    client.clubs = {
      p: [{ id: 7, name: 'Club Uno', attributes: ['parking'] }],
    };
    client.courts = { '7': [{ id: 3, name: 'Cancha 3', sports: [] }] };
    client.slots = { '7_3_2022-12-05': [] };

    const [club] = await handler.execute(
      new GetAvailabilityQuery('p', new Date('2022-12-05T00:00:00.000Z')),
    );

    expect(club).toMatchObject({ id: 7, name: 'Club Uno' });
    expect(club.courts[0]).toMatchObject({ id: 3, name: 'Cancha 3' });
  });

  it('resuelve clubes y canchas en paralelo en vez de secuencialmente', async () => {
    client.clubs = { p: [{ id: 1 }, { id: 2 }, { id: 3 }] };
    client.courts = { '1': [{ id: 1 }], '2': [{ id: 2 }], '3': [{ id: 3 }] };
    client.delayMs = 20;

    await handler.execute(
      new GetAvailabilityQuery('p', new Date('2022-12-05T00:00:00.000Z')),
    );

    expect(client.peakInFlight).toBeGreaterThan(1);
  });

  it('respeta el limite de concurrencia configurado', async () => {
    const courts = Array.from({ length: 40 }, (_, i) => ({ id: i }));
    client.clubs = { p: [{ id: 1 }] };
    client.courts = { '1': courts };
    client.delayMs = 5;
    const limitado = new GetAvailabilityHandler(client, {
      clubs: 1,
      courtsPerClub: 4,
    });

    await limitado.execute(
      new GetAvailabilityQuery('p', new Date('2022-12-05T00:00:00.000Z')),
    );

    expect(client.peakInFlight).toBeLessThanOrEqual(4);
  });

  it('degrada parcialmente: si falla una cancha el resto de la respuesta se sirve igual', async () => {
    client.clubs = { p: [{ id: 1 }] };
    client.courts = { '1': [{ id: 10 }, { id: 11 }] };
    client.slots = { '1_11_2022-12-05': [{ price: 1 } as Slot] };
    client.failSlots.add('1_10_2022-12-05');

    const [club] = await handler.execute(
      new GetAvailabilityQuery('p', new Date('2022-12-05T00:00:00.000Z')),
    );

    expect(club.courts).toEqual([
      { id: 10, available: [] },
      { id: 11, available: [{ price: 1 }] },
    ]);
  });

  it('si falla el listado de canchas devuelve el club sin canchas, no un error', async () => {
    client.clubs = { p: [{ id: 1 }, { id: 2 }] };
    client.courts = { '2': [{ id: 20 }] };
    client.failCourts.add(1);

    const response = await handler.execute(
      new GetAvailabilityQuery('p', new Date('2022-12-05T00:00:00.000Z')),
    );

    expect(response[0]).toEqual({ id: 1, courts: [] });
    expect(response[1].courts).toHaveLength(1);
  });

  it('devuelve vacio cuando la zona no tiene clubes, sin llamar al resto', async () => {
    const response = await handler.execute(
      new GetAvailabilityQuery('vacia', new Date('2022-12-05T00:00:00.000Z')),
    );

    expect(response).toEqual([]);
    expect(client.calls.courts).toBe(0);
  });

  it('si falla el listado de clubes y no hay nada cacheado, propaga el error', async () => {
    client.failClubs = true;

    await expect(
      handler.execute(
        new GetAvailabilityQuery('p', new Date('2022-12-05T00:00:00.000Z')),
      ),
    ).rejects.toThrow('clubs caido');
  });

  it('usa prefetchAvailableSlots y no vuelve a pedir lo que ya vino en el lote', async () => {
    client.clubs = { p: [{ id: 1 }] };
    client.courts = { '1': [{ id: 10 }, { id: 11 }] };
    const conPrefetch = Object.assign(client, {
      prefetchAvailableSlots: jest.fn(
        async () => new Map([[10, [{ price: 99 } as Slot]]]),
      ),
    });
    const h = new GetAvailabilityHandler(conPrefetch, {
      clubs: 8,
      courtsPerClub: 16,
    });

    const [club] = await h.execute(
      new GetAvailabilityQuery('p', new Date('2022-12-05T00:00:00.000Z')),
    );

    expect(club.courts[0].available).toEqual([{ price: 99 }]);
    expect(client.calls.slots).toBe(1);
  });

  it('sigue funcionando si el prefetch falla', async () => {
    client.clubs = { p: [{ id: 1 }] };
    client.courts = { '1': [{ id: 10 }] };
    client.slots = { '1_10_2022-12-05': [] };
    const conPrefetch = Object.assign(client, {
      prefetchAvailableSlots: jest.fn(async () => {
        throw new Error('redis caido');
      }),
    });
    const h = new GetAvailabilityHandler(conPrefetch, {
      clubs: 8,
      courtsPerClub: 16,
    });

    await expect(
      h.execute(
        new GetAvailabilityQuery('p', new Date('2022-12-05T00:00:00.000Z')),
      ),
    ).resolves.toEqual([{ id: 1, courts: [{ id: 10, available: [] }] }]);
  });
});
