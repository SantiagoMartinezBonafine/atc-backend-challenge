import { EntityL1Cache } from '../src/infrastructure/cache/entity-l1.cache.ts';
import { SoaSlotStore } from '../src/infrastructure/cache/soa-slot-store.ts';
import { CircuitBreaker } from '../src/infrastructure/resilience/circuit-breaker.ts';
import { SingleFlight } from '../src/infrastructure/resilience/single-flight.ts';
import { SlidingWindowRateLimiter } from '../src/infrastructure/resilience/sliding-window.rate-limiter.ts';
import { mapWithConcurrency } from '../src/shared/concurrency.ts';

const SCALE = Number(process.env.BENCH_SCALE ?? 50);
const CLUBES = Number(process.env.BENCH_CLUBS ?? 10);
const CANCHAS = Number(process.env.BENCH_COURTS ?? 5);
const TURNOS = Number(process.env.BENCH_SLOTS ?? 24);
const DIAS = 7;
const LLEGADAS_RPM = Number(process.env.BENCH_ARRIVAL_RPM ?? 300);
const VENTANA_MIN = Number(process.env.BENCH_WINDOW_MIN ?? 3);
const REQUESTS = Math.round(LLEGADAS_RPM * VENTANA_MIN);
const CONCURRENCIA = Number(process.env.BENCH_CONCURRENCY ?? 32);
const DIAS_CONSULTADOS = Number(process.env.BENCH_QUERY_DAYS ?? 2);
const EVENTO_CADA_MS = Number(process.env.BENCH_EVENT_MS ?? 10000);
const WARMUP_S = Number(process.env.BENCH_WARMUP_S ?? 180);
const ZONAS = ['zona-A', 'zona-B'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const L = {
  clubs: 3000 / SCALE,
  courts: 1000 / SCALE,
  slots: 500 / SCALE,
  ventana: 60000 / SCALE,
};

class MockAtcApi {
  constructor() {
    this.zonas = new Map();
    this.canchas = new Map();
    this.turnos = new Map();
    this.enVentana = 0;
    this.limite = 60;
    this.llamadas = 0;
    this.rechazos = 0;
    this.caida = false;

    let clubId = 1;
    for (const zona of ZONAS) {
      const clubes = [];
      for (let c = 0; c < CLUBES / ZONAS.length; c++, clubId++) {
        clubes.push({ id: clubId, name: `Club ${clubId}`, zone: { placeid: zona } });
        const canchas = [];
        for (let t = 1; t <= CANCHAS; t++) {
          canchas.push({ id: clubId * 100 + t, name: `Cancha ${t}` });
          this.turnos.set(
            `${clubId}:${clubId * 100 + t}`,
            Array.from({ length: TURNOS }, (_, i) => ({
              price: 8000 + i * 50,
              duration: 60,
              datetime: `2022-08-20 ${String(8 + (i % 14)).padStart(2, '0')}:00:00`,
              start: `${String(8 + (i % 14)).padStart(2, '0')}:00`,
              end: `${String(9 + (i % 14)).padStart(2, '0')}:00`,
              _priority: i % 3,
              booked: false,
            })),
          );
        }
        this.canchas.set(clubId, canchas);
      }
      this.zonas.set(zona, clubes);
    }
  }

  async #entrar() {
    this.llamadas++;
    if (this.caida) throw new Error('ECONNREFUSED');
    this.enVentana++;
    const t = setTimeout(() => this.enVentana--, L.ventana);
    t.unref?.();
    if (this.enVentana > this.limite) {
      this.rechazos++;
      const err = new Error('Too many requests');
      err.response = { status: 429 };
      throw err;
    }
  }

  async getClubs(placeId) {
    await this.#entrar();
    await sleep(L.clubs);
    return (this.zonas.get(placeId) ?? []).map((c) => ({ ...c }));
  }

  async getCourts(clubId) {
    await this.#entrar();
    await sleep(L.courts);
    return (this.canchas.get(clubId) ?? []).map((c) => ({ ...c }));
  }

  async getAvailableSlots(clubId, courtId) {
    await this.#entrar();
    await sleep(L.slots);
    return this.verdadDeCancha(clubId, courtId);
  }

  verdadDeCancha(clubId, courtId) {
    return (this.turnos.get(`${clubId}:${courtId}`) ?? [])
      .filter((s) => !s.booked)
      .map(({ booked, ...slot }) => slot);
  }

  verdadDeZona(placeId) {
    return (this.zonas.get(placeId) ?? []).map((club) => ({
      id: club.id,
      courts: (this.canchas.get(club.id) ?? []).map((court) => ({
        id: court.id,
        available: this.verdadDeCancha(club.id, court.id).map(
          (s) => `${s.datetime}|${s.start}|${s.end}|${s.price}|${s.duration}|${s._priority}`,
        ),
      })),
    }));
  }

  emitirEvento(onEvento) {
    const r = Math.random();
    const clubes = [...this.canchas.keys()];
    const clubId = clubes[(Math.random() * clubes.length) | 0];
    const canchas = this.canchas.get(clubId);
    const court = canchas[(Math.random() * canchas.length) | 0];
    if (r < 0.6) {
      const slots = this.turnos.get(`${clubId}:${court.id}`);
      const slot = slots[(Math.random() * slots.length) | 0];
      slot.booked = !slot.booked;
      onEvento({
        type: slot.booked ? 'booking_created' : 'booking_cancelled',
        clubId,
        courtId: court.id,
      });
      return;
    }
    if (r < 0.9) {
      onEvento({ type: 'court_updated', clubId, courtId: court.id, fields: ['name'] });
      return;
    }
    onEvento({ type: 'club_updated', clubId, fields: ['attributes'] });
  }
}

function crearOriginal(api) {
  return {
    nombre: 'ORIGINAL (secuencial, sin cache)',
    onEvento() {},
    async buscar(placeId) {
      const out = [];
      const clubs = await api.getClubs(placeId);
      for (const club of clubs) {
        const courts = await api.getCourts(club.id);
        const conDisponibilidad = [];
        for (const court of courts) {
          const slots = await api.getAvailableSlots(club.id, court.id);
          conDisponibilidad.push({ ...court, available: slots });
        }
        out.push({ ...club, courts: conDisponibilidad });
      }
      return out;
    },
  };
}

function crearOptimizada(api) {
  const l2 = new Map();
  const LATENCIA_REDIS = 0.5 / SCALE;
  const slotsL1 = new SoaSlotStore({ maxBytes: 128 * 1024 * 1024 });
  const clubsL1 = new EntityL1Cache(5000);
  const courtsL1 = new EntityL1Cache(5000);
  const flight = new SingleFlight();
  const limiter = new SlidingWindowRateLimiter({
    limit: 60,
    windowMs: L.ventana,
    headroom: 5,
    backgroundFloor: 10,
  });
  const breaker = new CircuitBreaker({
    failureThreshold: 5,
    openDurationMs: 10000 / SCALE,
    successThreshold: 2,
  });
  const TTL = { soft: 600000 / SCALE, hard: 43200000 / SCALE };
  const stats = { l1: 0, l2: 0, upstream: 0, stale: 0 };

  const idxCourtDates = new Map();
  const idxClubPlaces = new Map();
  const idxClubCourts = new Map();

  const l2get = async (key) => {
    await sleep(LATENCIA_REDIS);
    const e = l2.get(key);
    if (!e) return null;
    if (Date.now() > e.hard) {
      l2.delete(key);
      return null;
    }
    return { value: e.value, isStale: Date.now() > e.soft };
  };
  const l2set = async (key, value) => {
    l2.set(key, { value, soft: Date.now() + TTL.soft, hard: Date.now() + TTL.hard });
  };

  const upstream = async (fn) => {
    if (!breaker.canAttempt()) throw new Error('circuito abierto');
    await limiter.acquire('user', 8000 / SCALE);
    stats.upstream++;
    return breaker.execute(fn);
  };

  const refrescar = (key, fn) => {
    void flight.run(`refresh:${key}`, fn).catch(() => undefined);
  };

  const getClubs = async (placeId) => {
    const key = `clubs:${placeId}`;
    const l1 = clubsL1.get(key);
    if (l1 && !l1.isStale) {
      stats.l1++;
      return l1.value;
    }
    const hit = await l2get(key);
    if (hit && !hit.isStale) {
      stats.l2++;
      clubsL1.set(key, hit.value, TTL.soft, TTL.hard);
      return hit.value;
    }
    if (l1 || hit) {
      stats.stale++;
      refrescar(key, () => getClubsUpstream(placeId));
      return (l1 ?? hit).value;
    }
    try {
      return await flight.run(key, () => getClubsUpstream(placeId));
    } catch (e) {
      if (hit) {
        stats.stale++;
        return hit.value;
      }
      throw e;
    }
  };

  const getClubsUpstream = async (placeId) => {
    const key = `clubs:${placeId}`;
    const clubs = await upstream(() => api.getClubs(placeId));
    clubsL1.set(key, clubs, TTL.soft, TTL.hard);
    await l2set(key, clubs);
    for (const c of clubs) {
      if (!idxClubPlaces.has(c.id)) idxClubPlaces.set(c.id, new Set());
      idxClubPlaces.get(c.id).add(placeId);
    }
    return clubs;
  };

  const getCourtsUpstream = async (clubId) => {
    const key = `courts:${clubId}`;
    const courts = await upstream(() => api.getCourts(clubId));
    courtsL1.set(key, courts, TTL.soft, TTL.hard);
    await l2set(key, courts);
    idxClubCourts.set(clubId, courts.map((c) => c.id));
    return courts;
  };

  const getSlotsUpstream = async (clubId, courtId, dateKey) => {
    const key = `slots:${clubId}:${courtId}:${dateKey}`;
    const slots = await upstream(() => api.getAvailableSlots(clubId, courtId));
    slotsL1.set(key, slots, TTL.soft, TTL.hard);
    await l2set(key, slots);
    const ik = `${clubId}:${courtId}`;
    if (!idxCourtDates.has(ik)) idxCourtDates.set(ik, new Set());
    idxCourtDates.get(ik).add(dateKey);
    return slots;
  };

  const getCourts = async (clubId) => {
    const key = `courts:${clubId}`;
    const l1 = courtsL1.get(key);
    if (l1 && !l1.isStale) {
      stats.l1++;
      return l1.value;
    }
    const hit = await l2get(key);
    if (hit && !hit.isStale) {
      stats.l2++;
      courtsL1.set(key, hit.value, TTL.soft, TTL.hard);
      return hit.value;
    }
    if (l1 || hit) {
      stats.stale++;
      refrescar(key, () => getCourtsUpstream(clubId));
      return (l1 ?? hit).value;
    }
    try {
      return await flight.run(key, () => getCourtsUpstream(clubId));
    } catch (e) {
      if (hit) {
        stats.stale++;
        return hit.value;
      }
      throw e;
    }
  };

  const getSlots = async (clubId, courtId, dateKey) => {
    const key = `slots:${clubId}:${courtId}:${dateKey}`;
    const l1 = slotsL1.get(key);
    if (l1 && !l1.isStale) {
      stats.l1++;
      return l1.slots;
    }
    const hit = await l2get(key);
    if (hit && !hit.isStale) {
      stats.l2++;
      slotsL1.set(key, hit.value, TTL.soft, TTL.hard);
      return hit.value;
    }
    if (l1 || hit) {
      stats.stale++;
      refrescar(key, () => getSlotsUpstream(clubId, courtId, dateKey));
      return l1 ? l1.slots : hit.value;
    }
    try {
      return await flight.run(key, () => getSlotsUpstream(clubId, courtId, dateKey));
    } catch (e) {
      if (hit) {
        stats.stale++;
        return hit.value;
      }
      throw e;
    }
  };

  return {
    nombre: 'OPTIMIZADA (L1 SoA + L2 + single-flight + rate limit)',
    stats: () => ({ ...stats, flight: flight.stats(), limiter: limiter.stats() }),

    onEvento(evento) {
      if (evento.type === 'booking_created' || evento.type === 'booking_cancelled') {
        const fechas = idxCourtDates.get(`${evento.clubId}:${evento.courtId}`);
        for (const d of fechas ?? []) {
          const k = `slots:${evento.clubId}:${evento.courtId}:${d}`;
          l2.delete(k);
          slotsL1.delete(k);
        }
        return;
      }
      if (evento.type === 'court_updated') {
        l2.delete(`courts:${evento.clubId}`);
        courtsL1.delete(`courts:${evento.clubId}`);
        return;
      }
      if (evento.type === 'club_updated') {
        for (const p of idxClubPlaces.get(evento.clubId) ?? []) {
          l2.delete(`clubs:${p}`);
          clubsL1.delete(`clubs:${p}`);
        }
        if (evento.fields?.includes('openhours')) {
          for (const courtId of idxClubCourts.get(evento.clubId) ?? []) {
            this.onEvento({
              type: 'booking_created',
              clubId: evento.clubId,
              courtId,
            });
          }
        }
      }
    },

    async buscar(placeId, dateKey) {
      const clubs = await getClubs(placeId);
      return mapWithConcurrency(clubs, 8, async (club) => {
        let courts = [];
        try {
          courts = await getCourts(club.id);
        } catch {
          return { ...club, courts: [] };
        }
        const disponibilidad = await mapWithConcurrency(courts, 16, async (court) => {
          try {
            return { ...court, available: await getSlots(club.id, court.id, dateKey) };
          } catch {
            return { ...court, available: [], __degradada: true };
          }
        });
        return { ...club, courts: disponibilidad };
      });
    },
  };
}

const pct = (arr, p) => {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

const fechas = Array.from({ length: DIAS }, (_, i) => `2022-08-${25 + i}`);
const fmt = (n) =>
  n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`;

function comparar(api, zona, respuesta) {
  const verdad = api.verdadDeZona(zona);
  const obtenido = respuesta.map((c) => ({
    id: c.id,
    courts: c.courts.map((ct) => ({
      id: ct.id,
      available: ct.available.map(
        (s) => `${s.datetime}|${s.start}|${s.end}|${s.price}|${s.duration}|${s._priority}`,
      ),
    })),
  }));
  const degradada = respuesta.some((c) => c.courts.some((ct) => ct.__degradada));
  if (degradada) return 'incompleta';
  return JSON.stringify(verdad) === JSON.stringify(obtenido) ? 'exacta' : 'desactualizada';
}

async function escenarioLatencia(crear) {
  const api = new MockAtcApi();
  const impl = crear(api);
  const t0 = Date.now();
  await impl.buscar(ZONAS[0], fechas[0]).catch(() => null);
  const fria = (Date.now() - t0) * SCALE;
  const llamadasFria = api.llamadas;
  const t1 = Date.now();
  await impl.buscar(ZONAS[0], fechas[0]).catch(() => null);
  const caliente = (Date.now() - t1) * SCALE;
  return {
    nombre: impl.nombre,
    fria,
    caliente,
    llamadasFria,
    llamadasCaliente: api.llamadas - llamadasFria,
  };
}

async function escenarioCarga(crear, { precalentar = false } = {}) {
  const api = new MockAtcApi();
  const impl = crear(api);

  let llamadasWarmup = 0;
  if (precalentar) {
    const inicio = Date.now();
    const limiteReal = (WARMUP_S * 1000) / SCALE;
    while (Date.now() - inicio < limiteReal) {
      for (const zona of ZONAS) {
        for (let d = 0; d < DIAS_CONSULTADOS; d++) {
          await impl.buscar(zona, fechas[d]).catch(() => null);
        }
      }
    }
    llamadasWarmup = api.llamadas;
  }
  const baseStats = impl.stats?.() ?? null;
  const latencias = [];
  const calidad = { exacta: 0, desactualizada: 0, incompleta: 0 };
  let fallidas = 0;
  let completadas = 0;

  const eventos = setInterval(
    () => api.emitirEvento((e) => impl.onEvento(e)),
    EVENTO_CADA_MS / SCALE,
  );

  const intervaloLlegadaReal = 60000 / LLEGADAS_RPM / SCALE;
  const t0 = Date.now();
  const enVuelo = new Set();

  for (let i = 0; i < REQUESTS; i++) {
    while (enVuelo.size >= CONCURRENCIA) await Promise.race(enVuelo);
    const zona = ZONAS[i % ZONAS.length];
    const dateKey = fechas[i % DIAS_CONSULTADOS];
    const inicio = Date.now();
    const tarea = impl
      .buscar(zona, dateKey)
      .then(
        (respuesta) => {
          latencias.push((Date.now() - inicio) * SCALE);
          calidad[comparar(api, zona, respuesta)]++;
          completadas++;
        },
        () => {
          fallidas++;
          latencias.push((Date.now() - inicio) * SCALE);
        },
      )
      .finally(() => enVuelo.delete(tarea));
    enVuelo.add(tarea);
    await sleep(intervaloLlegadaReal);
  }
  await Promise.all(enVuelo);

  const duracion = Date.now() - t0;
  clearInterval(eventos);

  return {
    nombre: impl.nombre,
    p50: pct(latencias, 50),
    p95: pct(latencias, 95),
    p99: pct(latencias, 99),
    max: Math.max(...latencias),
    throughputRpm: completadas / ((duracion * SCALE) / 60000),
    fallidas,
    calidad,
    llamadasUpstream: api.llamadas - llamadasWarmup,
    llamadasWarmup,
    respuestas429: api.rechazos,
    exito: completadas / REQUESTS,
    extra: (() => {
      const ahora = impl.stats?.();
      if (!ahora) return null;
      if (!baseStats) return ahora;
      return {
        l1: ahora.l1 - baseStats.l1,
        l2: ahora.l2 - baseStats.l2,
        upstream: ahora.upstream - baseStats.upstream,
        stale: ahora.stale - baseStats.stale,
        flight: {
          executed: ahora.flight.executed - baseStats.flight.executed,
          coalesced: ahora.flight.coalesced - baseStats.flight.coalesced,
        },
      };
    })(),
  };
}

console.log('\n===================================================================');
console.log(' Benchmark ATC — implementacion original vs optimizada');
console.log('===================================================================');
console.log(
  `Topologia: ${CLUBES} clubes / ${CANCHAS} canchas por club / ${TURNOS} turnos / ${DIAS} dias`,
);
console.log(
  `Latencias del mock: /clubs 3000 ms, /courts 1000 ms, /slots 500 ms; limite 60 req/min`,
);
console.log(
  `Escala temporal 1:${SCALE} (se comprime el tiempo; los numeros se reportan en tiempo real equivalente)`,
);

console.log('\n--- ESCENARIO 1 y 2: un usuario, sin eventos ---');
console.log('(cache fria = primera busqueda; cache caliente = la misma busqueda repetida)\n');
for (const crear of [crearOriginal, crearOptimizada]) {
  const r = await escenarioLatencia(crear);
  console.log(`  ${r.nombre}`);
  console.log(
    `     cache fria    : ${fmt(r.fria).padStart(8)}   (${r.llamadasFria} llamadas al upstream)`,
  );
  console.log(
    `     cache caliente: ${fmt(r.caliente).padStart(8)}   (${r.llamadasCaliente} llamadas al upstream)\n`,
  );
}

console.log(
  `--- ESCENARIO 3: carga sostenida — ${LLEGADAS_RPM} busquedas/min durante ${VENTANA_MIN} min ` +
    `(${REQUESTS} en total), ${DIAS_CONSULTADOS} fechas consultadas, 1 evento cada ${
      EVENTO_CADA_MS / 1000
    } s ---\n`,
);
const carga = [];
for (const crear of [crearOriginal, crearOptimizada]) {
  const r = await escenarioCarga(crear, { precalentar: crear !== crearOriginal });
  carga.push(r);
  const totalOk = r.calidad.exacta + r.calidad.desactualizada + r.calidad.incompleta;
  console.log(`  ${r.nombre}`);
  console.log(
    r.fallidas === REQUESTS
      ? '     latencia p50 / p95 / p99 : n/a (todas las busquedas fallaron)'
      : `     latencia p50 / p95 / p99 : ${fmt(r.p50)} / ${fmt(r.p95)} / ${fmt(r.p99)}`,
  );
  console.log(
    `     respuestas utiles        : ${(r.exito * 100).toFixed(1)}% ` +
      `(${r.throughputRpm.toFixed(0)} respuestas/min efectivas)`,
  );
  console.log(`     busquedas fallidas       : ${r.fallidas} / ${REQUESTS}`);
  console.log(
    `     llamadas al upstream     : ${r.llamadasUpstream}` +
      (r.llamadasWarmup ? `  (+${r.llamadasWarmup} en el warm-up previo)` : ''),
  );
  console.log(`     429 devueltos por el mock: ${r.respuestas429}`);
  console.log(
    `     calidad de la respuesta  : ${r.calidad.exacta} exactas, ` +
      `${r.calidad.desactualizada} desactualizadas, ${r.calidad.incompleta} incompletas (de ${totalOk})`,
  );
  if (r.extra) {
    console.log(
      `     hits L1 / L2 / upstream  : ${r.extra.l1} / ${r.extra.l2} / ${r.extra.upstream}   ` +
        `(stale servidos: ${r.extra.stale})`,
    );
    console.log(
      `     single-flight            : ${r.extra.flight.executed} ejecutadas, ${r.extra.flight.coalesced} colapsadas`,
    );
  }
  console.log('');
}

const [orig, opt] = carga;
console.log('=== Resumen del escenario de carga ===');
console.log(
  `  p95 de latencia   : ${
    orig.fallidas === REQUESTS ? 'sin respuestas' : fmt(orig.p95)
  }  ->  ${fmt(opt.p95)}`,
);
console.log(
  `  respuestas utiles : ${(orig.exito * 100).toFixed(0)}%  ->  ${(opt.exito * 100).toFixed(0)}%`,
);
console.log(`  llamadas upstream : ${orig.llamadasUpstream}  ->  ${opt.llamadasUpstream}`);
console.log(`  429 recibidos     : ${orig.respuestas429}  ->  ${opt.respuestas429}`);
console.log(`  busquedas fallidas: ${orig.fallidas}  ->  ${opt.fallidas}`);
console.log('');
