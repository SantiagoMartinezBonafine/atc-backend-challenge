# Solución

Servicio de búsqueda de disponibilidad optimizado sobre una API upstream lenta
(3 s en `/clubs`) y limitada a **60 requests por minuto**.

El enunciado original está en [README.md](README.md). El razonamiento archivo por
archivo está en [docs/DECISIONES.md](docs/DECISIONES.md) — el código no lleva
comentarios, todo el *por qué* vive ahí.

---

## Qué se hizo

Una cadena de decoradores sobre el puerto `AlquilaTuCanchaClient`, que conserva
su firma original. El dominio no cambió: no sabe que existe caché, rate limit ni
circuit breaker.

```
SearchController → QueryBus → GetAvailabilityHandler
                                     │  puerto AlquilaTuCanchaClient
                                     ▼
                  CachedAlquilaTuCanchaClient
                  L1 (SoA + LRU) → L2 (Redis) → single-flight → stale-while-revalidate
                                     │
                                     ▼
                ResilientAlquilaTuCanchaClient
                circuit breaker → rate limit → retry con jitter
                                     │
                                     ▼
                  HTTPAlquilaTuCanchaClient   (axios, keep-alive, timeout)

EventsController → EventBus → handlers de dominio
                                     │  puerto AvailabilityCacheInvalidator
                                     ▼
                             CacheInvalidator
```

---

## Por qué de esa forma, y no de otra

**El recurso escaso no es CPU: son 60 requests por minuto.** Todo el diseño se
ordena por eso. Por eso el coalescing va primero, por eso el TTL es largo, por
eso la invalidación es quirúrgica y por eso el trabajo de fondo tiene un piso de
presupuesto reservado.

### 1. Leer el mock cambió el diseño

`getSlots()` filtra `court.available` por `!slot.booked`, y ese flag vive en **un
único objeto por cancha compartido por todas las fechas**. Una reserva en la
cancha 140 cambia la disponibilidad en las 7 fechas, no sólo en la del evento.
Encima, el `datetime` que viaja en el evento trae la fecha base del dataset
(`2022-08-20`), así que ni siquiera se podría deducir la fecha real.

Por eso una reserva invalida **todas** las fechas cacheadas de esa cancha.
Invalidar sólo la del evento habría dejado 6 de 7 sirviendo datos incorrectos.

### 2. Ventana deslizante, no token bucket

El hook `onRequest` del mock hace `count++`, rechaza si supera 60, y decrementa
60 s después: es una ventana móvil que permite gastar las 60 de una.

Un token bucket con capacidad C y reposición R permite hasta `C + R·60s`. Para
admitir la ráfaga completa hay que poner C = 60, y entonces se pueden gastar 120
en un minuto. Bajar C a 10 es seguro pero mata la ráfaga y una búsqueda en frío
(31 llamadas) pasa a tardar minutos.

La única forma de tener ráfaga completa **y** cero 429 es replicar la semántica
del upstream contando timestamps. Con esto los 429 pasaron de 900 a 0.

### 3. El TTL es la red de seguridad, no el mecanismo de frescura

La intuición dice "datos volátiles, TTL corto". Con TTL de 60 s el benchmark
generaba ~340 refrescos de fondo en 3 minutos contra un presupuesto de 55
requests/min: consumía todo el presupuesto releyendo datos que no habían
cambiado.

Con invalidación por eventos, el TTL sólo cubre el caso de un evento perdido. Al
subirlo a 10 minutos las llamadas al upstream cayeron de 275 a 26 y el p95 bajó
de 8,4 s a menos de 600 ms.

### 4. Invalidación quirúrgica: borrar lo mínimo que dejó de ser verdad

Cada entrada borrada de más es un request extra contra un upstream que tolera 60
por minuto.

| Evento | Qué se invalida |
| --- | --- |
| `booking_created` / `booking_cancelled` | Turnos de esa cancha, todas las fechas |
| `club_updated` con `openhours` | Ficha del club + turnos de todas sus canchas |
| `club_updated` sin `openhours` | Sólo la lista de clubes de sus zonas |
| `court_updated` | Sólo la lista de canchas del club |
| Cualquiera con `fields` vacío | Nada |

Las fechas a invalidar salen de índices inversos (`SMEMBERS`), nunca de
`KEYS`/`SCAN`, que en Redis son O(N) sobre todo el keyspace y bloquean el server.

### 5. Structure-of-Arrays para los turnos

Los turnos son el 95 % del volumen del caché en memoria. Guardarlos en columnas
dentro de un único `ArrayBuffer` por entrada, con los strings internados, baja de
305 B a 21 B por turno y elimina ~3 órdenes de magnitud de objetos que el GC
tiene que recorrer: un `ArrayBuffer` es opaco para el marcado.

Se aplica **sólo** a los turnos. Clubes y canchas son pocos y heterogéneos: ahí
un LRU sobre `Map` común es lo correcto.

---

## Resultados

Medidos con `npm run bench:sim`, que reproduce las latencias y el rate limit
reales del mock usando los módulos reales de `src/`.

### Latencia de una búsqueda

![Latencia por búsqueda](docs/graficos/1-latencia-por-busqueda.png)

### Bajo carga sostenida: 300 búsquedas/min durante 3 minutos

![Percentiles bajo carga](docs/graficos/2-percentiles-bajo-carga.png)

La implementación original no aparece porque no devolvió ni una respuesta: las
900 búsquedas terminaron en 429.

### Presupuesto de requests

![Presupuesto de requests](docs/graficos/3-presupuesto-de-requests.png)

### Correctitud

![Calidad de la respuesta](docs/graficos/4-calidad-de-respuesta.png)

Una caché rápida que devuelve basura no sirve: cada respuesta se compara contra
la disponibilidad real en el instante en que se emitió, turno por turno y campo
por campo. La comparación contra el endpoint `/test` del mock real la hace
`npm run verify`.

### De dónde sale cada lectura

![Origen de las lecturas](docs/graficos/6-origen-de-las-lecturas.png)

### Memoria del caché de turnos

![Memoria SoA vs AoS](docs/graficos/5-memoria-soa-vs-aos.png)

---

## Cómo correrlo

```bash
./scripts/traer-datos-del-mock.sh   # baja mock/data/*.json del repo original
npm install
docker compose up -d                # api + mock + redis

curl "localhost:3000/search?placeId=ChIJW9fXNZNTtpURV6VYAumGQOw&date=2022-08-25"
curl "localhost:3000/metrics"       # hit rate, presupuesto, breaker, memoria
```

## Tests

```bash
npm test          # unitarios (Jest)
npm run test:bdd  # casos de uso en Gherkin (Cucumber, en español)
npm run test:e2e  # contrato HTTP de punta a punta
npm run verify    # compara /search contra /test del mock, 7 días × 2 zonas
npm run selftest  # invariantes críticos con fuzz, sin necesitar node_modules
```

Los unitarios verifican unidades; Cucumber verifica casos de uso en lenguaje de
negocio, porque "si la API está caída devolvé el último dato conocido" es un
requisito, no un detalle de implementación.

## Benchmarks

```bash
npm run bench:sim     # comparación original vs optimizada
npm run bench:memory  # SoA vs Array-of-Structures
npm run bench:load    # carga real contra docker-compose
npm run bench:graficos
```

---

## Qué faltaría, en orden

1. **Rate limiter distribuido.** Hoy cada instancia tiene su propio presupuesto,
   así que con N réplicas hay que dividir el límite por N. Lo correcto es un
   script Lua en Redis con fallback al limitador local. Es la limitación más
   importante de la solución actual.
2. **Eventos perdidos.** Si el servicio está caído cuando llega un evento, esa
   invalidación se pierde y sólo la recupera el TTL de 10 minutos.
3. **Métricas en formato Prometheus** en vez del JSON de `/metrics`.
4. **Warm-up por popularidad** en vez de round-robin.
