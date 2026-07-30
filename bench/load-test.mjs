const API = process.env.API_URL ?? 'http://localhost:3000';
const RPS = Number(process.env.RPS ?? 30);
const DURACION_S = Number(process.env.DURATION_S ?? 30);
const PLACES = (
  process.env.PLACE_IDS ??
  'ChIJW9fXNZNTtpURV6VYAumGQOw,ChIJoYUAHyvmopUR4xJzVPBE_Lw'
).split(',');
const DIAS = Number(process.env.DAYS ?? 7);

const fechas = Array.from({ length: DIAS }, (_, i) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + i);
  return d.toISOString().slice(0, 10);
});

const latencias = [];
const codigos = new Map();
let enVuelo = 0;
let picoEnVuelo = 0;
let errores = 0;

const pct = (p) => {
  if (!latencias.length) return 0;
  const s = [...latencias].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

async function disparar(i) {
  const placeId = PLACES[i % PLACES.length];
  const date = fechas[i % fechas.length];
  const inicio = performance.now();
  enVuelo++;
  picoEnVuelo = Math.max(picoEnVuelo, enVuelo);
  try {
    const res = await fetch(`${API}/search?placeId=${placeId}&date=${date}`);
    await res.arrayBuffer();
    codigos.set(res.status, (codigos.get(res.status) ?? 0) + 1);
    latencias.push(performance.now() - inicio);
  } catch (error) {
    errores++;
    codigos.set('error', (codigos.get('error') ?? 0) + 1);
  } finally {
    enVuelo--;
  }
}

console.log(
  `\nCarga: ${RPS} req/s durante ${DURACION_S} s contra ${API}\n` +
    `Zonas: ${PLACES.length}, fechas: ${DIAS}\n`,
);

const totales = RPS * DURACION_S;
const intervalo = 1000 / RPS;
const t0 = performance.now();
const pendientes = [];

for (let i = 0; i < totales; i++) {
  pendientes.push(disparar(i));
  const objetivo = t0 + (i + 1) * intervalo;
  const esperar = objetivo - performance.now();
  if (esperar > 0) await new Promise((r) => setTimeout(r, esperar));
}
await Promise.all(pendientes);
const duracion = (performance.now() - t0) / 1000;

console.log('--- Resultados ---');
console.log(`  requests           : ${totales} en ${duracion.toFixed(1)} s`);
console.log(`  throughput real    : ${(totales / duracion).toFixed(1)} req/s`);
console.log(`  latencia p50       : ${pct(50).toFixed(0)} ms`);
console.log(`  latencia p95       : ${pct(95).toFixed(0)} ms`);
console.log(`  latencia p99       : ${pct(99).toFixed(0)} ms`);
console.log(`  latencia maxima    : ${Math.max(...latencias).toFixed(0)} ms`);
console.log(`  pico de requests en vuelo: ${picoEnVuelo}`);
console.log(`  errores de red     : ${errores}`);
for (const [codigo, n] of [...codigos].sort()) {
  console.log(`  HTTP ${codigo}          : ${n}`);
}

try {
  const metrics = await (await fetch(`${API}/metrics`)).json();
  console.log('\n--- Metricas del servicio ---');
  console.log(JSON.stringify(metrics, null, 2));
} catch {
  console.log('\n(no se pudo leer /metrics)');
}
