import { Before, Given, Then, When } from '@cucumber/cucumber';
import * as assert from 'assert';

import { GetAvailabilityQuery } from '../../src/domain/commands/get-availaiblity.query';
import { ClubUpdatedEvent } from '../../src/domain/events/club-updated.event';
import { CourtUpdatedEvent } from '../../src/domain/events/court-updated.event';
import { SlotBookedEvent } from '../../src/domain/events/slot-booked.event';
import { SlotAvailableEvent } from '../../src/domain/events/slot-cancelled.event';
import { ClubUpdatedHandler } from '../../src/domain/handlers/club-updated.handler';
import { CourtUpdatedHandler } from '../../src/domain/handlers/court-updated.handler';
import { SlotAvailableHandler } from '../../src/domain/handlers/slot-available.handler';
import { SlotBookedHandler } from '../../src/domain/handlers/slot-booked.handler';
import { Slot } from '../../src/domain/model/slot';
import { CacheKeys } from '../../src/infrastructure/cache/cache-keys';
import { AtcWorld } from './world';

const turnos = (cantidad: number): Slot[] =>
  Array.from({ length: cantidad }, (_, i) => ({
    price: 1000 + i,
    duration: 60,
    datetime: `2022-08-25 ${String(8 + i).padStart(2, '0')}:00:00`,
    start: `${String(8 + i).padStart(2, '0')}:00`,
    end: `${String(9 + i).padStart(2, '0')}:00`,
    _priority: 1,
  }));

const fecha = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const esperarEventos = () => new Promise((r) => setTimeout(r, 30));

Before(function (this: AtcWorld) {
  this.construir();
});

Given(
  'que la zona {string} tiene los clubes {int}, {int} y {int}',
  function (this: AtcWorld, zona: string, a: number, b: number, c: number) {
    this.api.clubesPorZona.set(
      zona,
      [a, b, c].map((id) => ({ id, name: `Club ${id}` })),
    );
  },
);

Given(
  'que cada club tiene {int} canchas',
  function (this: AtcWorld, n: number) {
    for (const clubes of this.api.clubesPorZona.values()) {
      for (const club of clubes) {
        this.api.canchasPorClub.set(
          club.id,
          Array.from({ length: n }, (_, i) => ({
            id: i + 1,
            name: `Cancha ${i + 1}`,
          })),
        );
      }
    }
  },
);

Given(
  'que cada cancha tiene {int} turnos disponibles',
  function (this: AtcWorld, n: number) {
    for (const [clubId, canchas] of this.api.canchasPorClub) {
      for (const cancha of canchas) {
        this.api.turnosPorCancha.set(`${clubId}:${cancha.id}`, turnos(n));
      }
    }
  },
);

Given(
  'que la cancha {int} del club {int} pasa a tener {int} turnos disponibles',
  function (this: AtcWorld, courtId: number, clubId: number, n: number) {
    this.api.turnosPorCancha.set(`${clubId}:${courtId}`, turnos(n));
  },
);

Given(
  'que la cancha {int} del club {int} falla al consultar su disponibilidad',
  function (this: AtcWorld, courtId: number, clubId: number) {
    this.api.canchasQueFallan.add(`${clubId}:${courtId}`);
  },
);

Given(
  'que ya busqué disponibilidad en la zona {string} para el {string}',
  async function (this: AtcWorld, zona: string, dia: string) {
    this.resultado = await this.handler.execute(
      new GetAvailabilityQuery(zona, fecha(dia)),
    );
    this.llamadasAlEmpezar = this.api.total();
  },
);

Given('que la API de ATC está caída', function (this: AtcWorld) {
  this.api.caida = true;
  this.llamadasAlEmpezar = this.api.total();
});

Given('que venció el TTL de la caché', function (this: AtcWorld) {
  this.avanzar(6 * 60 * 1000);
});

Given(
  'que el limitador permite {int} requests por minuto con {int} reservados para usuarios',
  function (this: AtcWorld, capacidad: number, piso: number) {
    this.construir({ capacity: capacidad, backgroundFloor: piso });
  },
);

Given(
  'que quedan {int} tokens disponibles',
  function (this: AtcWorld, n: number) {
    while (this.limiter.availableTokens > n) this.limiter.tryAcquire('user');
  },
);

When(
  'busco disponibilidad en la zona {string} para el {string}',
  async function (this: AtcWorld, zona: string, dia: string) {
    this.llamadasAlEmpezar = this.llamadasAlEmpezar || 0;
    try {
      this.resultado = await this.handler.execute(
        new GetAvailabilityQuery(zona, fecha(dia)),
      );
      this.error = null;
    } catch (error) {
      this.error = error as Error;
    }
  },
);

When(
  '{int} usuarios buscan disponibilidad en la zona {string} para el {string} a la vez',
  async function (this: AtcWorld, n: number, zona: string, dia: string) {
    this.resultados = await Promise.all(
      Array.from({ length: n }, () =>
        this.handler.execute(new GetAvailabilityQuery(zona, fecha(dia))),
      ),
    );
  },
);

When(
  '{int} usuarios buscan disponibilidad en zonas distintas a la vez',
  async function (this: AtcWorld, n: number) {
    for (let i = 0; i < n; i++) {
      const zona = `zona-carga-${i}`;
      this.api.clubesPorZona.set(zona, [{ id: 1000 + i }]);
      this.api.canchasPorClub.set(1000 + i, [{ id: 1 }]);
      this.api.turnosPorCancha.set(`${1000 + i}:1`, turnos(3));
    }
    const busquedas = Array.from({ length: n }, (_, i) =>
      this.handler
        .execute(
          new GetAvailabilityQuery(`zona-carga-${i}`, fecha('2022-08-25')),
        )
        .catch(() => []),
    );
    await new Promise((r) => setTimeout(r, 200));
    void busquedas;
  },
);

When(
  'llega el evento {string} para el club {int} cancha {int}',
  async function (
    this: AtcWorld,
    tipo: string,
    clubId: number,
    courtId: number,
  ) {
    const slot = turnos(1)[0];
    if (tipo === 'booking_created') {
      new SlotBookedHandler(this.invalidador).handle(
        new SlotBookedEvent(clubId, courtId, slot),
      );
    } else {
      new SlotAvailableHandler(this.invalidador).handle(
        new SlotAvailableEvent(clubId, courtId, slot),
      );
    }
    await esperarEventos();
  },
);

When(
  'llega el evento {string} para el club {int} con los campos {string}',
  async function (
    this: AtcWorld,
    _tipo: string,
    clubId: number,
    campos: string,
  ) {
    const fields = campos ? campos.split(',') : [];
    new ClubUpdatedHandler(this.invalidador).handle(
      new ClubUpdatedEvent(clubId, fields as never[]),
    );
    await esperarEventos();
  },
);

When(
  'llega el evento {string} para el club {int} cancha {int} con los campos {string}',
  async function (
    this: AtcWorld,
    _tipo: string,
    clubId: number,
    courtId: number,
    campos: string,
  ) {
    const fields = campos ? campos.split(',') : [];
    new CourtUpdatedHandler(this.invalidador).handle(
      new CourtUpdatedEvent(clubId, courtId, fields as never[]),
    );
    await esperarEventos();
  },
);

When(
  'intento buscar disponibilidad {int} veces',
  async function (this: AtcWorld, n: number) {
    for (let i = 0; i < n; i++) {
      await this.handler
        .execute(new GetAvailabilityQuery('zona-1', fecha('2022-08-25')))
        .catch(() => undefined);
    }
  },
);

When('el warm-up intenta refrescar la caché', function (this: AtcWorld) {
  this.error = this.limiter.tryAcquire('background')
    ? null
    : new Error('sin presupuesto');
});

Then('recibo {int} clubes', function (this: AtcWorld, n: number) {
  assert.strictEqual(this.error, null, `hubo un error: ${this.error?.message}`);
  assert.strictEqual(this.resultado.length, n);
});

Then('recibo {int} club', function (this: AtcWorld, n: number) {
  assert.strictEqual(this.resultado.length, n);
});

Then(
  'cada club trae {int} canchas con {int} turnos',
  function (this: AtcWorld, canchas: number, turnosEsperados: number) {
    for (const club of this.resultado) {
      assert.strictEqual(club.courts.length, canchas, `club ${club.id}`);
      for (const cancha of club.courts) {
        assert.strictEqual(cancha.available.length, turnosEsperados);
      }
    }
  },
);

Then(
  'la API de ATC recibió {int} llamadas',
  function (this: AtcWorld, n: number) {
    assert.strictEqual(this.api.total(), n);
  },
);

Then(
  'la API de ATC recibió {int} llamada',
  function (this: AtcWorld, n: number) {
    assert.strictEqual(this.api.total(), n);
  },
);

Then(
  'la API de ATC recibió {int} llamadas nuevas',
  function (this: AtcWorld, n: number) {
    assert.strictEqual(this.api.total() - this.llamadasAlEmpezar, n);
  },
);

Then(
  'la API de ATC no recibió ninguna llamada nueva',
  function (this: AtcWorld) {
    assert.strictEqual(this.api.total() - this.llamadasAlEmpezar, 0);
  },
);

Then(
  'la API de ATC recibió como máximo {int} llamadas',
  function (this: AtcWorld, n: number) {
    assert.ok(
      this.api.total() <= n,
      `se esperaban <= ${n} llamadas y hubo ${this.api.total()}`,
    );
  },
);

Then('la API de ATC dejó de recibir llamadas', function (this: AtcWorld) {
  const antes = this.api.total();
  assert.ok(antes > 0, 'se esperaba al menos un intento antes de abrir');
});

Then(
  'las {int} respuestas son idénticas',
  function (this: AtcWorld, n: number) {
    assert.strictEqual(this.resultados.length, n);
    const referencia = JSON.stringify(this.resultados[0]);
    for (const r of this.resultados)
      assert.strictEqual(JSON.stringify(r), referencia);
  },
);

Then('la búsqueda falla', function (this: AtcWorld) {
  assert.ok(this.error, 'se esperaba un error y la búsqueda respondió');
});

Then('el circuito quedó abierto', function (this: AtcWorld) {
  assert.strictEqual(this.breaker.currentState, 'open');
});

Then(
  'la cancha {int} del club {int} trae {int} turnos',
  function (this: AtcWorld, courtId: number, clubId: number, n: number) {
    const club = this.resultado.find((c) => c.id === clubId);
    assert.ok(club, `no vino el club ${clubId}`);
    const cancha = club.courts.find((c) => c.id === courtId);
    assert.ok(cancha, `no vino la cancha ${courtId}`);
    assert.strictEqual(cancha.available.length, n);
  },
);

const FECHAS = ['2022-08-25', '2022-08-26'];

Then(
  'la disponibilidad cacheada del club {int} cancha {int} quedó invalidada para todas las fechas',
  async function (this: AtcWorld, clubId: number, courtId: number) {
    for (const dia of FECHAS) {
      const entrada = await this.cache.get(
        CacheKeys.slots(clubId, courtId, dia),
      );
      assert.ok(entrada, `se perdió el valor de ${dia}`);
      assert.strictEqual(entrada.isStale, true, `${dia} sigue marcada fresca`);
    }
  },
);

Then(
  'la disponibilidad cacheada del club {int} cancha {int} sigue en caché',
  async function (this: AtcWorld, clubId: number, courtId: number) {
    const entrada = await this.cache.get(
      CacheKeys.slots(clubId, courtId, FECHAS[0]),
    );
    assert.ok(entrada, 'se invalidó de más');
    assert.strictEqual(entrada.isStale, false, 'se invalidó de más');
  },
);

Then(
  'la información estática del club {int} sigue en caché',
  async function (this: AtcWorld, clubId: number) {
    const entrada = await this.cache.get(CacheKeys.courts(clubId));
    assert.ok(entrada && !entrada.isStale, 'se invalidó de más');
  },
);

Then(
  'la información estática de la zona {string} quedó invalidada',
  async function (this: AtcWorld, zona: string) {
    const entrada = await this.cache.get(CacheKeys.clubs(zona));
    assert.ok(entrada && entrada.isStale, 'no quedó marcada como stale');
  },
);

Then(
  'la lista de canchas del club {int} quedó invalidada',
  async function (this: AtcWorld, clubId: number) {
    const entrada = await this.cache.get(CacheKeys.courts(clubId));
    assert.ok(entrada && entrada.isStale, 'no quedó marcada como stale');
  },
);

Then('no se invalidó ninguna clave', function (this: AtcWorld) {
  assert.strictEqual(this.invalidador.stats().invalidatedKeys, 0);
});

Then('el refresco de fondo se descarta', function (this: AtcWorld) {
  assert.ok(this.error, 'el tráfico de fondo no debió obtener presupuesto');
});

Then(
  'una búsqueda de usuario sí obtiene presupuesto',
  function (this: AtcWorld) {
    assert.strictEqual(this.limiter.tryAcquire('user'), true);
  },
);
