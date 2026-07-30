import { InMemoryCacheAdapter } from './in-memory-cache.adapter';

describe('InMemoryCacheAdapter', () => {
  let now = 1000;
  const clock = () => now;
  let cache: InMemoryCacheAdapter;

  beforeEach(() => {
    now = 1000;
    cache = new InMemoryCacheAdapter(clock);
  });

  it('expire marca stale pero CONSERVA el valor', async () => {
    await cache.set('k', { a: 1 }, 10000, 100000);

    await cache.expire(['k']);

    const entrada = await cache.get<{ a: number }>('k');
    expect(entrada).not.toBeNull();
    expect(entrada!.isStale).toBe(true);
    expect(entrada!.value).toEqual({ a: 1 });
  });

  it('del si borra el valor', async () => {
    await cache.set('k', 1, 10000, 100000);

    await cache.del(['k']);

    expect(await cache.get('k')).toBeNull();
  });

  it('expire sobre una clave inexistente no explota', async () => {
    await expect(cache.expire(['no-existe'])).resolves.toBeUndefined();
  });

  it('los indices respetan el ttl del puerto', async () => {
    await cache.indexAdd('idx', ['a', 'b'], 5000);
    expect(await cache.indexMembers('idx')).toEqual(['a', 'b']);

    now += 5001;

    expect(await cache.indexMembers('idx')).toEqual([]);
  });

  it('acumula miembros mientras el indice siga vigente', async () => {
    await cache.indexAdd('idx', ['a'], 5000);
    now += 1000;
    await cache.indexAdd('idx', ['b'], 5000);

    expect(await cache.indexMembers('idx')).toEqual(['a', 'b']);
  });
});
