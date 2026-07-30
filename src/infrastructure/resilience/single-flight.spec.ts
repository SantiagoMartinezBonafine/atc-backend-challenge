import { SingleFlight } from './single-flight';

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('SingleFlight', () => {
  it('colapsa N llamadas concurrentes de la misma clave en una sola', async () => {
    const flight = new SingleFlight();
    const d = deferred<string>();
    const factory = jest.fn(() => d.promise);

    const calls = Promise.all(
      Array.from({ length: 200 }, () => flight.run('k', factory)),
    );
    d.resolve('valor');

    expect(await calls).toEqual(Array(200).fill('valor'));
    expect(factory).toHaveBeenCalledTimes(1);
    expect(flight.stats()).toEqual({ executed: 1, coalesced: 199 });
  });

  it('no mezcla claves distintas', async () => {
    const flight = new SingleFlight();

    const [a, b] = await Promise.all([
      flight.run('a', async () => 'A'),
      flight.run('b', async () => 'B'),
    ]);

    expect([a, b]).toEqual(['A', 'B']);
  });

  it('libera la clave cuando falla, para que el proximo pueda reintentar', async () => {
    const flight = new SingleFlight();

    await expect(
      flight.run('k', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(flight.size).toBe(0);

    await expect(flight.run('k', async () => 'ok')).resolves.toBe('ok');
  });

  it('propaga el error a todos los que se engancharon', async () => {
    const flight = new SingleFlight();
    const d = deferred<string>();

    const calls = [
      flight.run('k', () => d.promise).catch((e: Error) => e.message),
      flight.run('k', () => d.promise).catch((e: Error) => e.message),
    ];
    d.reject(new Error('caido'));

    expect(await Promise.all(calls)).toEqual(['caido', 'caido']);
  });

  it('captura tambien los errores sincronicos del factory', async () => {
    const flight = new SingleFlight();

    await expect(
      flight.run('k', () => {
        throw new Error('sync');
      }),
    ).rejects.toThrow('sync');
    expect(flight.size).toBe(0);
  });
});
