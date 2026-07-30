import { mapWithConcurrency } from './concurrency';

describe('mapWithConcurrency', () => {
  it('preserva el orden del input aunque terminen desordenados', async () => {
    const delays = [30, 5, 20, 1];

    const result = await mapWithConcurrency(delays, 4, async (ms, i) => {
      await new Promise((r) => setTimeout(r, ms));
      return i;
    });

    expect(result).toEqual([0, 1, 2, 3]);
  });

  it('nunca supera el limite de tareas en vuelo', async () => {
    let running = 0;
    let peak = 0;

    await mapWithConcurrency(Array.from({ length: 50 }), 5, async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
    });

    expect(peak).toBeLessThanOrEqual(5);
  });

  it('devuelve vacio sin lanzar workers si no hay items', async () => {
    const mapper = jest.fn();
    expect(await mapWithConcurrency([], 8, mapper)).toEqual([]);
    expect(mapper).not.toHaveBeenCalled();
  });

  it('propaga el error del mapper', async () => {
    await expect(
      mapWithConcurrency([1, 2], 2, async (n) => {
        if (n === 2) throw new Error('boom');
        return n;
      }),
    ).rejects.toThrow('boom');
  });
});
