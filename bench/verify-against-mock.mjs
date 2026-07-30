const API = process.env.API_URL ?? 'http://localhost:3000';
const MOCK = process.env.ATC_MOCK_URL ?? 'http://localhost:4000';
const PLACES = (
  process.env.PLACE_IDS ??
  'ChIJW9fXNZNTtpURV6VYAumGQOw,ChIJoYUAHyvmopUR4xJzVPBE_Lw'
).split(',');
const DIAS = Number(process.env.DAYS ?? 7);
const REINTENTOS = Number(process.env.RETRIES ?? 3);

const fechas = () => {
  const out = [];
  const hoy = new Date();
  for (let i = 0; i < DIAS; i++) {
    const d = new Date(hoy);
    d.setUTCDate(d.getUTCDate() + i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
};

const json = async (url) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
};

const limpiar = (valor) => {
  if (Array.isArray(valor)) return valor.map(limpiar);
  if (valor && typeof valor === 'object') {
    const salida = {};
    for (const clave of Object.keys(valor)) {
      if (clave === 'booked') continue;
      if (valor[clave] === undefined) continue;
      salida[clave] = limpiar(valor[clave]);
    }
    return salida;
  }
  return valor;
};

const normalizar = (clubes) =>
  (clubes ?? []).map((club) => ({
    ...limpiar(club),
    courts: (club.courts ?? []).map((court) => ({
      ...limpiar(court),
      available: (court.available ?? []).map(limpiar),
    })),
  }));

const primeraDiferencia = (esperado, obtenido, ruta = '') => {
  if (Array.isArray(esperado) || Array.isArray(obtenido)) {
    if (!Array.isArray(esperado) || !Array.isArray(obtenido)) {
      return `${ruta}: uno es lista y el otro no`;
    }
    if (esperado.length !== obtenido.length) {
      return `${ruta}: ${esperado.length} elementos esperados vs ${obtenido.length}`;
    }
    for (let i = 0; i < esperado.length; i++) {
      const d = primeraDiferencia(esperado[i], obtenido[i], `${ruta}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (
    esperado && obtenido &&
    typeof esperado === 'object' && typeof obtenido === 'object'
  ) {
    const claves = new Set([...Object.keys(esperado), ...Object.keys(obtenido)]);
    for (const clave of claves) {
      const d = primeraDiferencia(
        esperado[clave],
        obtenido[clave],
        ruta ? `${ruta}.${clave}` : clave,
      );
      if (d) return d;
    }
    return null;
  }
  if (JSON.stringify(esperado) !== JSON.stringify(obtenido)) {
    return `${ruta}: esperado ${JSON.stringify(esperado)} / obtenido ${JSON.stringify(obtenido)}`;
  }
  return null;
};

let total = 0;
let iguales = 0;
const errores = [];

for (const placeId of PLACES) {
  for (const date of fechas()) {
    total++;
    let diferencia = null;
    for (let intento = 1; intento <= REINTENTOS; intento++) {
      try {
        const t0 = Date.now();
        const obtenido = normalizar(
          await json(`${API}/search?placeId=${placeId}&date=${date}`),
        );
        const ms = Date.now() - t0;
        const esperado = normalizar(
          await json(`${MOCK}/test?placeId=${placeId}&date=${date}`),
        );
        diferencia = primeraDiferencia(esperado, obtenido);
        if (!diferencia) {
          iguales++;
          console.log(`  OK   ${placeId} ${date}  (${ms} ms)`);
          break;
        }
        if (intento < REINTENTOS) {
          await new Promise((r) => setTimeout(r, 1500));
        }
      } catch (error) {
        diferencia = error.message;
        if (intento < REINTENTOS) await new Promise((r) => setTimeout(r, 1500));
      }
    }
    if (diferencia) {
      console.log(`  DIF  ${placeId} ${date}  ->  ${diferencia}`);
      errores.push(`${placeId} ${date}: ${diferencia}`);
    }
  }
}

console.log(`\n${iguales}/${total} respuestas identicas a /test del mock`);
if (errores.length) process.exit(1);
