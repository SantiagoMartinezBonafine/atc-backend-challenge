import { EntityL1Cache } from './entity-l1.cache';

describe('EntityL1Cache', () => {
  let now = 0;
  const clock = () => now;

  beforeEach(() => {
    now = 0;
  });

  it('guarda y devuelve fresco antes del soft TTL', () => {
    const cache = new EntityL1Cache<number>(10, clock);
    cache.set('a', 1, 100, 1000);

    expect(cache.get('a')).toMatchObject({ value: 1, isStale: false });
  });

  it('marca stale entre el soft y el hard TTL', () => {
    const cache = new EntityL1Cache<number>(10, clock);
    cache.set('a', 1, 100, 1000);
    now = 150;

    expect(cache.get('a')).toMatchObject({ value: 1, isStale: true });
  });

  it('descarta pasado el hard TTL', () => {
    const cache = new EntityL1Cache<number>(10, clock);
    cache.set('a', 1, 100, 1000);
    now = 1001;

    expect(cache.get('a')).toBeNull();
  });

  it('evicciona el menos usado recientemente, no el mas viejo', () => {
    const cache = new EntityL1Cache<number>(2, clock);
    cache.set('a', 1, 1000, 1000);
    cache.set('b', 2, 1000, 1000);
    cache.get('a');
    cache.set('c', 3, 1000, 1000);

    expect(cache.get('a')).not.toBeNull();
    expect(cache.get('b')).toBeNull();
    expect(cache.get('c')).not.toBeNull();
  });

  it('reporta hit rate', () => {
    const cache = new EntityL1Cache<number>(10, clock);
    cache.set('a', 1, 1000, 1000);
    cache.get('a');
    cache.get('zzz');

    expect(cache.stats().hitRate).toBeCloseTo(0.5);
  });
});
