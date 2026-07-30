import { CircuitBreaker, CircuitOpenError } from './circuit-breaker';

describe('CircuitBreaker', () => {
  let now = 0;
  const clock = () => now;

  const build = () =>
    new CircuitBreaker({
      failureThreshold: 3,
      openDurationMs: 1000,
      successThreshold: 2,
      now: clock,
    });

  beforeEach(() => {
    now = 0;
  });

  it('empieza cerrado y deja pasar', async () => {
    const breaker = build();

    await expect(breaker.execute(async () => 'ok')).resolves.toBe('ok');
    expect(breaker.currentState).toBe('closed');
  });

  it('abre despues de N fallos consecutivos', async () => {
    const breaker = build();
    const boom = async () => {
      throw new Error('upstream caido');
    };

    for (let i = 0; i < 3; i++) {
      await expect(breaker.execute(boom)).rejects.toThrow('upstream caido');
    }

    expect(breaker.currentState).toBe('open');
  });

  it('con el circuito abierto falla en el acto sin llamar al upstream', async () => {
    const breaker = build();
    const boom = async () => {
      throw new Error('x');
    };
    for (let i = 0; i < 3; i++)
      await breaker.execute(boom).catch(() => undefined);

    const upstream = jest.fn();
    await expect(breaker.execute(upstream)).rejects.toBeInstanceOf(
      CircuitOpenError,
    );
    expect(upstream).not.toHaveBeenCalled();
  });

  it('un exito aislado reinicia el contador de fallos', async () => {
    const breaker = build();
    const boom = async () => {
      throw new Error('x');
    };
    await breaker.execute(boom).catch(() => undefined);
    await breaker.execute(boom).catch(() => undefined);
    await breaker.execute(async () => 'ok');
    await breaker.execute(boom).catch(() => undefined);

    expect(breaker.currentState).toBe('closed');
  });

  it('pasa a half-open al vencer la ventana y cierra tras los exitos requeridos', async () => {
    const breaker = build();
    const boom = async () => {
      throw new Error('x');
    };
    for (let i = 0; i < 3; i++)
      await breaker.execute(boom).catch(() => undefined);

    now += 1000;
    expect(breaker.currentState).toBe('half-open');

    await breaker.execute(async () => 'ok');
    expect(breaker.currentState).toBe('half-open');
    await breaker.execute(async () => 'ok');
    expect(breaker.currentState).toBe('closed');
  });

  it('un 4xx que no sea 429 NO cuenta como fallo del upstream', async () => {
    const breaker = build();
    const noEncontrado = async () => {
      throw { response: { status: 404 } };
    };
    const esFalloDeUpstream = (e: unknown) => {
      const status = (e as { response?: { status?: number } })?.response
        ?.status;
      return status === undefined || status === 429 || status >= 500;
    };

    for (let i = 0; i < 10; i++) {
      await breaker
        .execute(noEncontrado, esFalloDeUpstream)
        .catch(() => undefined);
    }

    expect(breaker.currentState).toBe('closed');
  });

  it('vuelve a abrir si falla la sonda en half-open', async () => {
    const breaker = build();
    const boom = async () => {
      throw new Error('x');
    };
    for (let i = 0; i < 3; i++)
      await breaker.execute(boom).catch(() => undefined);
    now += 1000;

    await breaker.execute(boom).catch(() => undefined);

    expect(breaker.currentState).toBe('open');
  });
});
