# Optimización del servicio de disponibilidad

De **0 % de respuestas útiles bajo carga a 100 %**, de **960 llamadas al upstream a 26**
en 3 minutos, **0 respuestas 429** y **900 de 900 respuestas exactas** contra el oráculo
del simulador, comparando cada turno campo por campo mientras llegan eventos.

La comparación contra el endpoint `/test` del mock real la hace `npm run verify`, que
compara la respuesta completa sin ordenar ni resumir.

- Qué se hizo y por qué: [SOLUCION.md](SOLUCION.md)
- Razonamiento archivo por archivo: [docs/DECISIONES.md](docs/DECISIONES.md)
- Gráficos y resultados crudos: [docs/graficos/](docs/graficos/) y [docs/benchmark-resultado.txt](docs/benchmark-resultado.txt)

---

## El problema, cuantificado

Una búsqueda hacía `1 + N + N×M` llamadas encadenadas. Con 5 clubes de 5 canchas son
31 llamadas: `3000 + 5×(1000 + 5×500)` = **20,5 s en el mejor caso**, y consume la
mitad del presupuesto minutal en una sola búsqueda.

El problema no es CPU. **El recurso escaso son 60 requests por minuto**, y todo el
diseño se ordena por eso.

## Lo que cambió el diseño: leer el mock, no sólo el enunciado

**1. El estado de reserva es global a la cancha, no por fecha.**
`getSlots()` filtra `court.available` por `!slot.booked`, y ese flag vive en un único
objeto por cancha compartido por todas las fechas. Una reserva en la cancha 140 cambia
la disponibilidad en las 7 fechas, no sólo en la del evento. Encima, el `datetime` que
viaja en el evento trae la fecha base del dataset (`2022-08-20`), así que tampoco se
podría deducir la fecha real.

→ Por eso una reserva invalida **todas** las fechas cacheadas de esa cancha. Invalidar
sólo la del evento habría dejado 6 de 7 sirviendo datos incorrectos, y la verificación
contra `/test` lo habría mostrado.

**2. El rate limit es una ventana deslizante.**
El hook `onRequest` hace `count++`, rechaza si supera 60 y decrementa 60 s después:
permite gastar las 60 de una. Un token bucket con capacidad C y reposición R permite
hasta `C + R·60s`; para admitir la ráfaga completa hay que poner C = 60 y entonces se
pueden gastar 120 en un minuto.

→ Implementé un limitador de ventana deslizante que replica esa semántica exacta.
**Los 429 pasaron de 900 a 0.**

## Arquitectura

Se respetó la arquitectura hexagonal: el dominio **no sabe** que existe caché, rate
limit ni circuit breaker. Todo son decoradores sobre el mismo puerto, que conserva su
firma original.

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

Se agregaron dos puertos al dominio: `CachePort` (modela *stale* explícitamente, porque
el enunciado pide preferir datos viejos a no responder) y `AvailabilityCacheInvalidator`
(para que los handlers de eventos expresen *qué dejó de ser verdad* sin importar
infraestructura). Al puerto principal se le agregó una sola operación **opcional**,
`prefetchAvailableSlots`, que resuelve N canchas con un `MGET` en vez de N `GET`.

## Decisiones y trade-offs

### El TTL es la red de seguridad, no el mecanismo de frescura

La intuición dice "datos volátiles, TTL corto". Con TTL de 60 s el benchmark generaba
~340 refrescos de fondo en 3 minutos contra un presupuesto de 55 requests/min:
consumía todo el presupuesto releyendo datos que no habían cambiado, y las búsquedas
reales quedaban esperando permisos.

Con invalidación por eventos el TTL sólo cubre el caso de un evento perdido. Al subirlo
a 10 minutos las llamadas al upstream cayeron de 275 a 26 y el p95 bajó de 8,4 s a
menos de 600 ms.

### Invalidación quirúrgica: borrar lo mínimo que dejó de ser verdad

| Evento | Qué se invalida |
| --- | --- |
| `booking_created` / `booking_cancelled` | Turnos de esa cancha, todas las fechas |
| `club_updated` con `openhours` | Ficha del club + turnos de todas sus canchas |
| `club_updated` sin `openhours` | Sólo la lista de clubes de sus zonas |
| `court_updated` | Sólo la lista de canchas del club |
| Cualquiera con `fields` vacío | Nada |

Las fechas a invalidar salen de índices inversos (`SMEMBERS`), nunca de `KEYS`/`SCAN`,
que en Redis son O(N) sobre todo el keyspace y bloquean el servidor.

### Single-flight primero

Es la defensa más barata contra el cache stampede y la de mayor impacto acá: 200
búsquedas concurrentes de la misma zona con caché fría generaban 200 llamadas idénticas;
con coalescing generan una.

### Structure-of-Arrays para los turnos

Los turnos son el 95 % del volumen del caché en memoria. Guardarlos en columnas dentro
de un único `ArrayBuffer` por entrada, con los strings internados, baja de **305 B a
21 B por turno (14,5×)** y elimina ~3 órdenes de magnitud de objetos que el GC tiene que
recorrer: un `ArrayBuffer` es opaco para el marcado.

Trade-off explícito: leer requiere re-materializar objetos. Es correcto porque los datos
cacheados viven **minutos** y los objetos de respuesta viven **milisegundos**: se
optimiza la residencia, no el transitorio. Se aplica **sólo** a los turnos; clubes y
canchas usan un LRU sobre `Map` común.

### Resiliencia

Orden de las capas: **circuit breaker → rate limiter → retry con jitter**. El breaker va
primero porque si el upstream está caído no tiene sentido gastar un permiso del
presupuesto en fallar. En *half-open* se admite una sola sonda. Si falla una cancha, esa
cancha vuelve con `available: []` y el resto de la respuesta se sirve igual.

## Resultados

| Métrica | Original | Optimizada |
| --- | --- | --- |
| Búsqueda con caché fría | 28,2 s | **6,1 s** |
| Búsqueda con caché caliente | 27,6 s | **~50 ms** |
| p95 con 300 búsquedas/min | sin respuestas | **0,2–0,6 s** |
| p99 con 300 búsquedas/min | sin respuestas | **1,1–1,9 s** |
| Respuestas útiles | 0 % (900/900 en 429) | **100 %** |
| Llamadas al upstream en 3 min | 960 | **26** |
| 429 recibidos | 900 | **0** |
| Respuestas exactas (oráculo estricto) | 0 | **900 / 900** |
| Memoria del caché de turnos | 305 B/turno | **21 B/turno** |

![Comparación de performance](docs/graficos/resumen.png)

## Tests

```bash
npm test          # unitarios (Jest, 60+ casos, reloj inyectado)
npm run test:bdd  # casos de uso en Gherkin (Cucumber, en español)
npm run test:e2e  # contrato HTTP de punta a punta
npm run verify    # compara /search contra /test del mock, 7 días × 2 zonas
npm run selftest  # invariantes críticos con fuzz, sin necesitar node_modules
```

Los unitarios verifican unidades; Cucumber verifica **casos de uso** en lenguaje de
negocio, porque "si la API está caída devolvé el último dato conocido" es un requisito
del enunciado, no un detalle de implementación.

El endpoint `/test` del mock **no se usa para resolver** el desafío, sólo para
comprobarlo (`bench/verify-against-mock.mjs`).

## Metodología del benchmark

`bench/simulate.mjs` reproduce las latencias exactas del mock, su límite de 60 requests
por ventana móvil implementado igual que el hook `onRequest`, y sus eventos aleatorios.
Corre con escala temporal 1:50; la lógica asíncrona es la real. Los componentes no
triviales son los **módulos reales de `src/`**, no copias.

Tres decisiones metodológicas:

1. **Escenarios separados**: caché fría, caché caliente y carga sostenida. Mezclarlos da
   un número que no significa nada.
2. **Llegadas pautadas, no ráfaga**. Tirar 200 búsquedas de golpe pediría ~350 claves
   distintas con un presupuesto de 60/min: el resultado estaría determinado por la
   física del límite, no por el diseño. También se evita el bucle cerrado de N workers,
   que esconde la degradación (*coordinated omission*).
3. **Se mide correctitud, no sólo latencia**: cada respuesta se compara contra la
   disponibilidad real en el instante en que se emitió.

*Limitación honesta*: el escenario de carga mide régimen permanente, con warm-up previo.
El arranque en frío se mide aparte y está limitado por la física del upstream: 31
llamadas a 60/min no se pueden hacer más rápido. Los percentiles varían entre corridas
por el entorno, por eso se reportan como rango.

## Supuestos

- Sólo se consultan fechas dentro de los próximos 7 días (declarado en el enunciado).
- La API mock puede estar caída en cualquier momento; ante falla se responde con el
  último valor conocido.
- El tráfico real se concentra en pocas zonas y en las fechas más cercanas.
- Una sola instancia de la API. Con N réplicas hay que dividir el límite de rate limit
  por N (`RATE_LIMIT_LIMIT`) hasta que el limitador sea distribuido.

## Iteraciones futuras, en orden de prioridad

1. **Rate limiter distribuido** con script Lua en Redis y fallback al local. Es la
   limitación más importante de esta solución.
2. **Eventos perdidos**: si el servicio está caído cuando llega un evento, esa
   invalidación se pierde y sólo la recupera el TTL. Se cierra con una cola persistente
   o un endpoint de reconciliación por hash.
3. **Métricas en formato Prometheus** en vez del JSON de `/metrics`.
4. **Warm-up por popularidad** en vez de round-robin.
5. **Compresión en Redis**: medir si el ahorro compensa el costo de CPU.

## Notas sobre el código

- El código **no lleva comentarios** por decisión explícita: el razonamiento es
  demasiado largo para vivir inline sin volver el código ilegible, y demasiado
  importante para perderse. Está en `docs/DECISIONES.md`, organizado por archivo, con un
  checklist de ocho invariantes que no se pueden romper.
- `mock/` no fue modificado.
- Se agregó Redis al `docker-compose.yml` (permitido por el enunciado) con
  `maxmemory-policy allkeys-lru`.
- `moment` fue reemplazado por formateo nativo: ~290 KB de bundle y un objeto por
  request sólo para imprimir `YYYY-MM-DD`.

## Investigación consultada

- Request coalescing / single-flight — `golang.org/x/sync/singleflight`
- Stale-while-revalidate — [RFC 5861](https://www.rfc-editor.org/rfc/rfc5861)
- Backoff exponencial con full jitter — [AWS Architecture Blog](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/)
- Circuit breaker — Michael Nygard, *Release It!*
- Coordinated omission — Gil Tene
- Data-oriented design / Structure-of-Arrays — Mike Acton
- [Costo de KEYS y SCAN en Redis](https://redis.io/docs/latest/commands/keys/) y [políticas de maxmemory](https://redis.io/docs/latest/develop/reference/eviction/)
- [Hidden classes e inline caches en V8](https://v8.dev/blog/fast-properties)
