import { SoaSlotStore } from '../src/infrastructure/cache/soa-slot-store.ts';

const CLUBES = Number(process.env.BENCH_CLUBS ?? 20);
const CANCHAS = Number(process.env.BENCH_COURTS ?? 8);
const DIAS = Number(process.env.BENCH_DAYS ?? 7);
const TURNOS = Number(process.env.BENCH_SLOTS ?? 24);

const fecha = (i) => `2022-08-${String(20 + i).padStart(2, '0')}`;

function generarTurnos(date) {
  const out = new Array(TURNOS);
  for (let i = 0; i < TURNOS; i++) {
    const h = 8 + (i % 14);
    out[i] = {
      price: 8000 + i * 50,
      duration: 60,
      datetime: `${date} ${String(h).padStart(2, '0')}:${i % 2 ? '30' : '00'}:00`,
      start: `${String(h).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
      end: `${String(h + 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`,
      _priority: i % 3,
    };
  }
  return out;
}

function medir(nombre, construir) {
  global.gc?.();
  global.gc?.();
  const antes = process.memoryUsage().heapUsed;
  const retenido = construir();
  global.gc?.();
  const despues = process.memoryUsage().heapUsed;
  if (!retenido) throw new Error('nada retenido');
  return { nombre, bytes: despues - antes, retenido };
}

const totalEntradas = CLUBES * CANCHAS * DIAS;
const totalTurnos = totalEntradas * TURNOS;

const aos = medir('Array-of-Structures (Map<string, Slot[]>)', () => {
  const map = new Map();
  for (let c = 0; c < CLUBES; c++) {
    for (let t = 0; t < CANCHAS; t++) {
      for (let d = 0; d < DIAS; d++) {
        map.set(`atc:v1:slots:${c}:${t}:${fecha(d)}`, generarTurnos(fecha(d)));
      }
    }
  }
  return map;
});

const soa = medir('Structure-of-Arrays (SoaSlotStore)', () => {
  const store = new SoaSlotStore({ maxBytes: 1024 * 1024 * 1024 });
  for (let c = 0; c < CLUBES; c++) {
    for (let t = 0; t < CANCHAS; t++) {
      for (let d = 0; d < DIAS; d++) {
        store.set(
          `atc:v1:slots:${c}:${t}:${fecha(d)}`,
          generarTurnos(fecha(d)),
          60000,
          600000,
        );
      }
    }
  }
  return store;
});

const mb = (b) => (b / 1048576).toFixed(2);
const porSlot = (b) => (b / totalTurnos).toFixed(1);

console.log('\n=== Memoria residente del L1 de disponibilidad ===');
console.log(
  `Topologia: ${CLUBES} clubes x ${CANCHAS} canchas x ${DIAS} dias x ${TURNOS} turnos`,
);
console.log(`Entradas: ${totalEntradas}   Turnos: ${totalTurnos}\n`);
for (const r of [aos, soa]) {
  console.log(
    `${r.nombre.padEnd(42)} ${mb(r.bytes).padStart(8)} MB   ${porSlot(
      r.bytes,
    ).padStart(6)} B/turno`,
  );
}
console.log(
  `\nReduccion: ${(aos.bytes / soa.bytes).toFixed(1)}x menos memoria residente`,
);
console.log(
  `Diccionario de strings internados: ${soa.retenido.stats().dictSize} entradas ` +
    `(en AoS habria ${totalTurnos * 3} strings)`,
);

const clave = `atc:v1:slots:0:0:${fecha(0)}`;
const original = JSON.stringify(aos.retenido.get(clave));
const recuperado = JSON.stringify(soa.retenido.get(clave).slots);
console.log(
  `Round-trip identico: ${original === recuperado ? 'SI' : 'NO — REVISAR'}`,
);
