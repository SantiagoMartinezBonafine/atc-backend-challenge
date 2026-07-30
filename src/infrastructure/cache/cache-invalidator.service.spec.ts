import { CacheInvalidator } from './cache-invalidator.service';
import { CacheKeys } from './cache-keys';
import { InMemoryCacheAdapter } from './in-memory-cache.adapter';
import { InvalidationBus, InvalidationMessage } from './invalidation.bus';

const estaStale = async (
  cache: InMemoryCacheAdapter,
  key: string,
): Promise<boolean> => {
  const entrada = await cache.get(key);
  return entrada !== null && entrada.isStale;
};

const sigueFresca = async (
  cache: InMemoryCacheAdapter,
  key: string,
): Promise<boolean> => {
  const entrada = await cache.get(key);
  return entrada !== null && !entrada.isStale;
};

describe('CacheInvalidator', () => {
  let cache: InMemoryCacheAdapter;
  let bus: InvalidationBus;
  let publicados: InvalidationMessage[];
  let invalidator: CacheInvalidator;

  const sembrar = async () => {
    await cache.set(CacheKeys.clubs('zona-a'), [{ id: 1 }], 1000, 100000);
    await cache.set(CacheKeys.clubs('zona-b'), [{ id: 1 }], 1000, 100000);
    await cache.set(
      CacheKeys.courts(1),
      [{ id: 10 }, { id: 11 }],
      1000,
      100000,
    );
    for (const date of ['2022-08-25', '2022-08-26', '2022-08-27']) {
      await cache.set(CacheKeys.slots(1, 10, date), [], 1000, 100000);
      await cache.set(CacheKeys.slots(1, 11, date), [], 1000, 100000);
      await cache.indexAdd(CacheKeys.idxCourtDates(1, 10), [date], 100000);
      await cache.indexAdd(CacheKeys.idxCourtDates(1, 11), [date], 100000);
    }
    await cache.indexAdd(CacheKeys.idxClubCourts(1), ['10', '11'], 100000);
    await cache.indexAdd(
      'atc:v1:idx:club-places:1',
      ['zona-a', 'zona-b'],
      100000,
    );
  };

  beforeEach(async () => {
    cache = new InMemoryCacheAdapter();
    bus = new InvalidationBus();
    publicados = [];
    bus.onInvalidate((m) => publicados.push(m));
    invalidator = new CacheInvalidator(cache, bus);
    await sembrar();
  });

  describe('booking_created / booking_cancelled', () => {
    it('invalida TODAS las fechas cacheadas de esa cancha', async () => {
      await invalidator.onBookingChanged(1, 10);

      for (const date of ['2022-08-25', '2022-08-26', '2022-08-27']) {
        expect(await estaStale(cache, CacheKeys.slots(1, 10, date))).toBe(true);
      }
    });

    it('no toca las otras canchas del club', async () => {
      await invalidator.onBookingChanged(1, 10);

      expect(
        await sigueFresca(cache, CacheKeys.slots(1, 11, '2022-08-25')),
      ).toBe(true);
    });

    it('no toca la informacion estatica de clubes ni canchas', async () => {
      await invalidator.onBookingChanged(1, 10);

      expect(await sigueFresca(cache, CacheKeys.clubs('zona-a'))).toBe(true);
      expect(await sigueFresca(cache, CacheKeys.courts(1))).toBe(true);
    });

    it('avisa al resto de las instancias por el bus', async () => {
      await invalidator.onBookingChanged(1, 10);

      expect(publicados).toContainEqual({
        kind: 'slots',
        clubId: 1,
        courtId: 10,
        dates: ['2022-08-25', '2022-08-26', '2022-08-27'],
      });
    });
  });

  describe('club_updated', () => {
    it('con openhours invalida la disponibilidad de todas las canchas del club', async () => {
      await invalidator.onClubUpdated(1, ['openhours']);

      expect(await estaStale(cache, CacheKeys.slots(1, 10, '2022-08-25'))).toBe(
        true,
      );
      expect(await estaStale(cache, CacheKeys.slots(1, 11, '2022-08-26'))).toBe(
        true,
      );
    });

    it('sin openhours NO toca la disponibilidad (solo la ficha del club)', async () => {
      await invalidator.onClubUpdated(1, ['logo_url', 'attributes']);

      expect(
        await sigueFresca(cache, CacheKeys.slots(1, 10, '2022-08-25')),
      ).toBe(true);
      expect(await estaStale(cache, CacheKeys.clubs('zona-a'))).toBe(true);
    });

    it('invalida la lista de clubes de TODAS las zonas donde aparece el club', async () => {
      await invalidator.onClubUpdated(1, ['attributes']);

      expect(await estaStale(cache, CacheKeys.clubs('zona-a'))).toBe(true);
      expect(await estaStale(cache, CacheKeys.clubs('zona-b'))).toBe(true);
    });

    it('con fields vacio no invalida nada: el mock puede mandar eventos sin cambios', async () => {
      await invalidator.onClubUpdated(1, []);

      expect(await sigueFresca(cache, CacheKeys.clubs('zona-a'))).toBe(true);
      expect(invalidator.stats().invalidatedKeys).toBe(0);
    });
  });

  describe('court_updated', () => {
    it('invalida solo la lista de canchas del club', async () => {
      await invalidator.onCourtUpdated(1, 10, ['name']);

      expect(await estaStale(cache, CacheKeys.courts(1))).toBe(true);
    });

    it('NO invalida la disponibilidad: el nombre no cambia los turnos libres', async () => {
      await invalidator.onCourtUpdated(1, 10, ['name', 'attributes']);

      expect(
        await sigueFresca(cache, CacheKeys.slots(1, 10, '2022-08-25')),
      ).toBe(true);
    });

    it('con fields vacio es no-op', async () => {
      await invalidator.onCourtUpdated(1, 10, []);

      expect(await sigueFresca(cache, CacheKeys.courts(1))).toBe(true);
    });
  });

  it('conserva el VALOR al invalidar, para poder servirlo si el upstream se cae', async () => {
    await invalidator.onBookingChanged(1, 10);

    const entrada = await cache.get(CacheKeys.slots(1, 10, '2022-08-25'));
    expect(entrada).not.toBeNull();
    expect(entrada!.isStale).toBe(true);
    expect(entrada!.value).toEqual([]);
  });

  it('no explota si no hay nada cacheado para invalidar', async () => {
    const vacio = new CacheInvalidator(new InMemoryCacheAdapter(), bus);

    await expect(vacio.onBookingChanged(99, 99)).resolves.toBeUndefined();
  });
});
