# Decisiones de implementación, archivo por archivo

El código fuente no lleva comentarios: todo el *por qué* vive acá. Este documento
es el que hay que leer antes de modificar cualquier cosa, porque varias
decisiones son contraintuitivas y están tomadas a partir de mediciones
concretas, no de preferencias de estilo.

Para el panorama general (arquitectura, resultados, guion de entrevista) ver el
[README](../README.md) y el documento técnico completo.

---

## Invariantes que no se pueden romper

Si vas a tocar el código, estas ocho cosas tienen que seguir siendo ciertas:

1. El dominio (`src/domain/`) **no importa nada** de `src/infrastructure/`.
2. Nunca se supera el límite de 60 requests en ninguna ventana móvil de 60 s.
3. Un evento de reserva invalida **todas** las fechas cacheadas de esa cancha.
4. Un `court_updated` **no** invalida disponibilidad.
5. Si el upstream falla y hay algo cacheado, se responde con lo cacheado.
6. La invalidación nunca usa `KEYS` ni `SCAN` de Redis.
7. Redis caído degrada el hit rate, nunca la disponibilidad.
8. El trabajo de fondo (warm-up, refrescos) nunca consume el presupuesto
   reservado para tráfico de usuario.

---

## Mapa de archivos

| Archivo | Responsabilidad | Decisión clave |
| --- | --- | --- |
| `domain/ports/aquila-tu-cancha.client.ts` | Puerto de salida a ATC | Conserva la firma original; una sola operación opcional agregada |
| `domain/ports/cache.port.ts` | Puerto de caché | Modela *stale* explícitamente |
| `domain/ports/availability-cache.port.ts` | Puerto de invalidación | Evita que el dominio importe infraestructura |
| `domain/handlers/get-availability.handler.ts` | Orquesta la búsqueda | Paralelismo acotado + degradación parcial |
| `domain/handlers/*-updated.handler.ts` | Reacción a eventos | Fire-and-forget contra el puerto de invalidación |
| `infrastructure/cache/soa-slot-store.ts` | L1 de turnos | Structure-of-Arrays sobre un `ArrayBuffer` |
| `infrastructure/cache/entity-l1.cache.ts` | L1 de clubes y canchas | LRU sobre `Map` sin nodos extra |
| `infrastructure/cache/redis-cache.adapter.ts` | L2 | Degrada en silencio, nunca bloquea |
| `infrastructure/cache/in-memory-cache.adapter.ts` | L2 alternativo | Backend de tests y fallback sin Redis |
| `infrastructure/cache/cache-keys.ts` | Claves e índices | Prefijo versionado, índices inversos |
| `infrastructure/cache/cache-invalidator.service.ts` | Invalidación quirúrgica | Una regla distinta por tipo de evento |
| `infrastructure/cache/invalidation.bus.ts` | Pub/sub del L1 | Propaga el borrado entre instancias |
| `infrastructure/resilience/sliding-window.rate-limiter.ts` | Presupuesto de requests | Replica la semántica exacta del mock |
| `infrastructure/resilience/token-bucket.rate-limiter.ts` | Alternativa descartada | Se conserva sólo para comparar |
| `infrastructure/resilience/circuit-breaker.ts` | Corte ante upstream caído | Sonda única en half-open |
| `infrastructure/resilience/single-flight.ts` | Coalescing | Registra la promesa antes del primer `await` |
| `infrastructure/clients/cached-*.ts` | Decorador de caché | L1 → L2 → single-flight → stale |
| `infrastructure/clients/resilient-*.ts` | Decorador de resiliencia | Breaker antes que rate limiter |
| `infrastructure/clients/http-*.ts` | Adaptador HTTP | Keep-alive, timeout, sin `moment` |
| `infrastructure/warmup/cache-warmer.service.ts` | Precalentado | Sólo con presupuesto ocioso |
| `shared/concurrency.ts` | `map` acotado | Aborta al primer error |

---

## Correcciones que salieron de la auditoría final

Cinco cosas que estaban mal y ahora no. Se documentan porque son justamente el
tipo de decisión que un lector futuro podría revertir sin darse cuenta.

**1. Invalidar marca stale, no borra.** El invalidador llamaba a `del()`, lo que
destruía el único fallback que teníamos. Escenario concreto: sistema caliente,
llega un `club_updated`, se borra la lista de clubes, y en ese instante el mock se
cae. La siguiente búsqueda no tenía nada que servir y devolvía 500 — exactamente
lo contrario de "es preferible devolver resultados desactualizados que no devolver
nada". Ahora `CachePort.expire()` reescribe el sobre poniendo el soft TTL en 0 y
conserva el valor y el hard TTL (en Redis con `SET ... KEEPTTL`). El resultado es
que la entrada queda *stale*: se sirve al toque y se refresca de fondo.

**2. `getClubs` protegido en el handler.** Las canchas y los turnos tenían
`try/catch` con degradación parcial, pero la llamada a `getClubs` no: cualquier
`CircuitOpenError` o timeout del rate limiter se propagaba y Nest devolvía 500.
Ahora hay un `safeGetClubs` simétrico a `safeGetCourts`.

**3. Un 404 del mock no es una caída del mock.** `mock/server.js` devuelve **404
cuando una cancha no tiene turnos** y cuando un club no tiene canchas. Ese 404
llegaba al circuit breaker como fallo: con `failureThreshold: 5`, cinco canchas
llenas abrían el circuito diez segundos y tumbaban todo el upstream. Ahora el
cliente HTTP trata el 404 como lista vacía (`validateStatus`) y el breaker recibe
un predicado que sólo cuenta como fallo los 429, los 5xx y los errores de red: si
el upstream contestó 4xx, está vivo.

**4. El warm-up usa el día local.** `toDateKey` trabaja en UTC, y el horizonte
arrancaba en `new Date()` con `setUTCDate`. Con zona horaria negativa, después de
las 21:00 locales el día 0 del warm-up ya era mañana y el "hoy" que pide el
usuario nunca se precalentaba. Ahora el horizonte se construye desde el año, mes y
día **locales**.

**5. El oráculo del benchmark compara turnos, no cantidades.** Comparaba
`available.length`, con lo cual dos turnos distintos pero en igual cantidad
pasaban como correctos. Ahora compara `datetime|start|end|price|duration|_priority`
de cada turno. Con el oráculo estricto el resultado sigue siendo 900/900.

---

## Dominio

### `ports/aquila-tu-cancha.client.ts`

Las tres firmas originales se mantienen intactas. El dominio no sabe que existe
caché, rate limit ni circuit breaker: toda esa mecánica vive en adaptadores que
decoran este mismo puerto. Gracias a eso `GetAvailabilityHandler` se testea con
un fake de veinte líneas.

Se agregó una sola operación **opcional**, `prefetchAvailableSlots`. Es un *best
effort*: devuelve únicamente las canchas que el adaptador puede resolver sin
tocar el upstream, en un solo round-trip (`MGET`) en lugar de N. Es opcional a
propósito: un adaptador que no la implemente sigue siendo válido y el handler cae
al camino de a una cancha.

### `ports/cache.port.ts`

El puerto modela explícitamente el concepto de **stale** (`isStale`, `storedAt`,
`softExpiresAt`) porque el requisito del challenge es preferir datos
desactualizados antes que no responder. Si el puerto sólo tuviera `get`/`set`,
esa política habría quedado escondida en la implementación.

### `ports/availability-cache.port.ts`

Los handlers de eventos son dominio: expresan **qué dejó de ser verdad** ("se
reservó un turno en esta cancha"), no **cómo** se borra de Redis. La
implementación concreta —índices inversos, pub/sub, L1/L2— vive en
infraestructura. Sin este puerto el dominio importaría de infraestructura y se
rompería la dirección de las dependencias de la arquitectura hexagonal.

### `model/club.ts`, `model/court.ts`

El mock devuelve el club y la cancha con una cantidad variable de atributos. Se
tipa lo conocido y se deja un index signature para no perder información al
serializar: el contrato de `/search` tiene que ser idéntico al de `/test`.

### `handlers/get-availability.handler.ts`

Tres cambios respecto del original:

**1. Secuencial → paralelo acotado.** El original recorría clubes y canchas con
`for ... await`, o sea sumaba latencias: 3000 ms (clubs) + N × 1000 ms (courts) +
N×M × 500 ms (slots). Con 10 clubes de 5 canchas eso da ~38 segundos. Ahora se
resuelven en paralelo con un límite configurable, y el tiempo pasa de ~suma a
~máximo.

Se acota en vez de usar `Promise.all` libre porque un club puede tener 30
canchas: sin límite se encolan 30 requests que el rate limiter va a frenar igual,
pero mientras tanto ya se reservaron 30 sockets y 30 closures. Acotar mantiene el
uso de memoria plano y predecible bajo carga.

**2. Lectura en lote.** Si el adaptador expone `prefetchAvailableSlots`, se
resuelve de caché la disponibilidad de todas las canchas del club de una sola vez
(un `MGET` en vez de N `GET`) y sólo se va al upstream por las que faltan.

**3. Degradación parcial.** Si falla una cancha no se cae toda la búsqueda: esa
cancha vuelve con `available: []` y el resto se sirve igual. Si falla el listado
de canchas de un club, el club vuelve sin canchas. El enunciado es explícito en
que responder algo incompleto es mejor que no responder.

El handler sigue dependiendo únicamente del puerto: no conoce Redis, ni el rate
limiter, ni el breaker.

### `handlers/slot-booked.handler.ts` y `slot-available.handler.ts`

No se espera el resultado de la invalidación (`void this.invalidator...`): el
mock hace fire-and-forget del `POST /events` y el handler no debe quedar
bloqueado esperando a Redis. Los errores se loguean dentro del invalidador.

---

## Caché

### `cache/cache-keys.ts`

El prefijo lleva versión (`atc:v1:`): si cambia la forma de lo cacheado alcanza
con subir la versión para invalidar todo, sin tocar Redis a mano ni hacer
`FLUSHDB`. **Todas** las claves —incluidos los índices y el prefijo de purga del
L1— se construyen acá; una revisión encontró prefijos hardcodeados en otros
archivos que habrían roto la invalidación en silencio al subir la versión.

Los índices inversos existen para poder invalidar sin usar `KEYS` ni `SCAN`, que
en Redis son O(N) sobre todo el keyspace y bloquean el servidor. Un evento llega
con `(clubId, courtId)` y necesitamos saber qué fechas hay cacheadas para esa
cancha: eso lo responde un `SMEMBERS` O(1) amortizado. Se mantienen tres:
zona→clubes, club→zonas y cancha→fechas.

### `cache/soa-slot-store.ts` — Structure of Arrays

**El problema.** El L1 guarda, para las 7 fechas soportadas, los turnos de cada
cancha de cada club. Con Array-of-Structures cada turno es un objeto V8
independiente:

```
header + 6 punteros           ~=  64 B
string "2022-08-25 10:30:00"  ~=  56 B
string "10:30" x2             ~=  64 B
-----------------------------------
total                         ~= 305 B por turno (medido)
```

Y, peor que los bytes, **un objeto por turno**: el marcado del GC recorre
punteros, no bytes.

**La solución.** Los campos van en columnas dentro de un único `ArrayBuffer` por
entrada, y los strings se internan en un diccionario global. Para una misma fecha
existen ~48 `datetime` distintos y ~48 horarios, compartidos por todas las
canchas de todos los clubes, con lo cual el costo de los strings se amortiza a
casi cero. Un `ArrayBuffer` es un solo objeto opaco para el GC: no tiene punteros
adentro, así que el marcado lo saltea entero.

Layout por turno (24 B), con los offsets elegidos para que cada vista quede
alineada a su tamaño:

```
[  0 ..  8n )  price       float64   (alineado a 8)
[ 8n .. 12n )  datetimeId  uint32    (8n es múltiplo de 4)
[12n .. 16n )  startId     uint32
[16n .. 20n )  endId       uint32
[20n .. 22n )  duration    uint16    (20n es par)
[22n .. 24n )  priority    int16
```

**Medido** (`npm run bench:memory`, 20 clubes × 8 canchas × 7 días × 24 turnos):
7,81 MB → 0,54 MB. 305 B/turno → 21 B/turno. **14,5×** menos memoria residente,
con round-trip verificado idéntico.

**Historia del layout.** La primera versión usaba seis `TypedArray`
independientes y daba sólo 4,1×: con entradas chicas (24 turnos) los ~96 B de
header de cada `TypedArray` pesaban más que los datos. Con un buffer único y
vistas creadas al vuelo el overhead fijo por entrada bajó de ~576 B a ~96 B.

**Por qué `uint32` y no `uint16` para los ids.** Una revisión encontró que con
más de 65.535 strings internados los ids se truncaban en silencio y los horarios
salían cambiados. Cuestan 4 B más por turno y eliminan una clase entera de bug.
Por la misma razón `duration` y `_priority`, que siguen en 16 bits, **saturan**
en vez de truncar: un valor fuera de rango sería un dato corrupto y es preferible
un tope visible a un número inventado.

**Trade-off explícito.** Leer requiere re-materializar objetos `Slot`, o sea O(n)
alocaciones transitorias. Es la decisión correcta porque los datos cacheados
viven **minutos** mientras que los objetos de respuesta viven **milisegundos**:
se optimiza la residencia (que es lo que presiona el heap viejo) y no el
transitorio (que muere en la nursery, donde el scavenger es prácticamente
gratis).

**`peek()` vs `get()`.** `peek` consulta la frescura sin materializar nada. Lo
usa el camino de lote: si la entrada está stale se descarta igual, y materializar
30 canchas × 24 turnos serían ~700 objetos al pedo. Poder mirar los metadatos sin
tocar los datos es literalmente la razón de ser de una estructura columnar.

**Materialización.** Los objetos se construyen siempre con las propiedades en el
mismo orden, para que V8 reutilice un único hidden class y las lecturas
posteriores usen inline caches monomórficos.

**LRU.** Se usa un `Map` común aprovechando que en JS itera en orden de
inserción: re-insertar en cada lectura lo convierte en una LRU O(1) sin lista
doblemente enlazada ni objetos de nodo extra.

**Barrido antes de evictar.** `evictIfNeeded` primero descarta las entradas
vencidas por hard TTL. Sin ese paso una entrada muerta sólo se liberaba si
alguien volvía a leer justo esa clave, con lo cual el presupuesto de bytes se
llenaba de datos que ya nadie puede usar y se terminaba evictando información
viva.

**Compactación del diccionario.** El diccionario de strings sólo crece. Cuando
supera el umbral se reconstruye a partir de las entradas vivas y se remapean los
ids: es O(total de turnos) pero corre muy rara vez; sin esto habría una fuga
lenta al rotar fechas. Después de compactar **se sube el umbral** (histéresis):
si el diccionario sigue grande es porque esos strings están realmente en uso, y
sin la histéresis se recompactaría en cada escritura siguiente — medido en 3,4 ms
por `set` con 7.200 turnos.

**`deleteByPrefix`** recorre el `Map` una sola vez sin materializar un array
intermedio con todas las claves.

**Por qué no SoA en todos lados.** Clubes y canchas son pocos, de forma
heterogénea y con campos anidados. Ahí conviene un LRU sobre `Map` común.
Columnarizar tiene sentido cuando hay volumen y forma homogénea.

### `cache/entity-l1.cache.ts`

Mismo truco de LRU sobre `Map` que el SoA, con soft/hard TTL. Se usa para clubes
y canchas, que son entidades chicas y heterogéneas. Para turnos se usa
`SoaSlotStore` porque son el 95 % del volumen y ahí conviene columnarizar.

### `cache/redis-cache.adapter.ts`

- `enableOfflineQueue: false`: si Redis está caído queremos fallar en el acto y
  caer al L1 o al upstream, no acumular comandos en memoria hasta explotar.
- `commandTimeout` de 250 ms: la caché nunca puede ser el cuello de botella; si
  tarda más que el presupuesto, se la trata como miss.
- Todo error se traga y se degrada: una caché caída degrada performance, jamás
  disponibilidad.
- `MGET` en `getMany`: una sola ida y vuelta para las N canchas de un club en vez
  de N.

En `docker-compose`, `maxmemory-policy allkeys-lru`: una caché llena debe
degradar hit rate, no romper.

### `cache/in-memory-cache.adapter.ts`

Cumple dos roles: backend determinista en tests y fallback cuando Redis no está.
`indexAdd` **respeta el ttl** del puerto; sin eso los índices inversos crecían sin
techo (una fecha nueva por cancha por día calendario) cuando se corre sin Redis.

### `cache/invalidation.bus.ts`

El L2 es compartido, así que borrar una clave ahí alcanza para todos. El L1 en
cambio es por proceso: si la instancia A recibe el evento y borra su L1, la
instancia B seguiría sirviendo el valor viejo hasta que venza su TTL. Con un
pub/sub de Redis el borrado se propaga en milisegundos. Si Redis no está, la
invalidación queda local y el L1 tiene TTL corto como red de seguridad: se
degrada la consistencia, nunca la disponibilidad.

Redis exige una **conexión dedicada** en modo subscriber, por eso se hace
`raw.duplicate()`. El emisor ignora su propio eco: la instancia que publicó ya
invalidó su L1.

**Las fechas viajan en el mensaje.** Antes el receptor escaneaba todas las claves
del L1 buscando por prefijo: con 70.000 entradas eso bloqueaba el event loop
~6 ms por evento, y un `club_updated` con `openhours` dispara un mensaje por
cancha (>100 ms). Mandando las fechas se borran las ~7 claves exactas en O(7).

### `cache/cache-invalidator.service.ts`

La regla es: borrar lo **mínimo** que dejó de ser verdad, y ni un byte más. Cada
entrada que se borra de más es un request extra contra un upstream que sólo
tolera 60 por minuto.

**Descubrimiento clave sobre el mock.** Leyendo `mock/data/index.js`:
`getSlots(clubId, courtId, date)` filtra `court.available` por `!slot.booked` y
después reemplaza la fecha del string `datetime`. El flag `booked` vive en **un
único objeto slot por cancha, compartido por todas las fechas**.

Consecuencia: una reserva en la cancha 140 cambia la disponibilidad de la cancha
140 en **las 7 fechas**, no sólo en la del evento. Además el `datetime` que viaja
en el evento trae la fecha base del dataset (`2022-08-20`), así que tampoco
serviría para deducir la fecha real. Invalidar sólo la fecha del evento habría
dejado 6 de 7 fechas sirviendo datos incorrectos, y el chequeo contra `/test` lo
habría mostrado como diferencia.

| Evento | Qué se invalida | Por qué |
| --- | --- | --- |
| `booking_created` / `booking_cancelled` | Turnos de esa cancha en todas las fechas cacheadas | `booked` es global a la cancha |
| `club_updated` con `openhours` | Ficha del club en todas las zonas + turnos de todas sus canchas | El horario de apertura sí cambia la disponibilidad |
| `club_updated` sin `openhours` | Sólo la lista de clubes de las zonas donde aparece | Logo, fondo y atributos no tocan los turnos |
| `court_updated` | Sólo la lista de canchas del club | Nombre y atributos no cambian los turnos libres |
| Cualquiera con `fields` vacío | Nada | El mock filtra los campos al azar y puede quedar vacío |

El caso de `court_updated` es donde una invalidación perezosa "por las dudas"
habría costado N requests al upstream sin ninguna necesidad.

**Se invalida, no se refresca.** Refrescar proactivamente en cada evento serían
~25 requests/min sólo de refrescos (6 eventos/min × 60 % de reservas × 7 fechas)
contra un presupuesto de 55. Se invalida perezosamente y el warm-up repuebla
usando únicamente el presupuesto ocioso.

---

## Resiliencia

### `resilience/sliding-window.rate-limiter.ts`

**Por qué ventana deslizante y no token bucket.** El hook `onRequest` del mock
hace:

```js
request_count++;
if (request_count > REQUESTS_PER_MINUTE) -> 429
setTimeout(() => request_count--, 60_000)
```

O sea: "como máximo N requests en cualquier ventana móvil de 60 s", y permite
gastar las 60 de golpe.

Un token bucket con capacidad C y reposición R garantiza como máximo `C + R·t` en
una ventana `t`. Para que un bucket permita la ráfaga completa hay que poner
C = 60, pero entonces en 60 s puede gastar hasta 120: el doble del límite. Y si
se baja C a 10 para ser seguro, se pierde la ráfaga y una búsqueda en frío
(31 llamadas) pasa a tardar minutos.

La única forma de tener **ambas** cosas —ráfaga completa y cero 429— es replicar
la semántica exacta del upstream: contar las marcas de tiempo de la ventana. Es
la lectura de `mock/server.js` lo que determina el algoritmo, no al revés. Con
esto los 429 pasaron de 900 a 0 en el benchmark.

**Implementación.** Buffer circular de timestamps: O(1) amortizado y memoria fija
(`limit` números), sin el `shift()` de array que sería O(n) por request.

**Reloj monotónico.** Con `Date.now()` un ajuste de NTP hacia atrás deja marcas
"en el futuro" y el limitador deja de liberar permisos durante todo el desfasaje
—medido: 6 s de retroceso = 6 s sin servicio—. Por eso el default es
`performance.now()`.

**Backpressure.** La cola de espera tiene tope. Encolar sin límite convierte una
sobrecarga transitoria en una fuga de memoria: medido, 50.000 esperas = 50.001
timers y +56 MB de heap. La cola es FIFO con índice de cabeza en lugar de
`shift()` (con 50.000 esperas, `shift()` movía ~2,75 M elementos por ciclo de
drenaje) y se compacta cuando queda vacía.

**Despertar preciso.** El drenaje se programa exactamente para cuando expira la
request más vieja: no hay polling ciego, el próximo permiso se libera en un
instante conocido. El timer de drenaje se cancela y se `unref`-ea cuando la cola
queda vacía.

**Piso reservado.** Los últimos permisos quedan para tráfico de usuario. El
warm-up y los refrescos piden con prioridad `background` y **fallan rápido** si el
presupuesto está por debajo del piso, en vez de encolarse.

**Timers y `unref`.** El timeout de espera de un `acquire` **no** se `unref`-ea.
Es un temporizador de trabajo en curso: si se lo desreferencia y no queda nada
más en el event loop, Node cierra el proceso con la promesa colgada (esto pasó y
se detectó con el benchmark). Sólo se `unref`-ean los timers **periódicos** de
fondo, nunca los que sostienen un request.

### `resilience/token-bucket.rate-limiter.ts`

Se conserva por completitud y está cubierto por tests, pero **no** es la
estrategia por defecto, por la razón de arriba. Se dejó el código para poder
comparar ambas estrategias con el mismo benchmark.

### `resilience/circuit-breaker.ts`

El enunciado dice que la API mock puede estar caída en cualquier momento. Sin
breaker, cada request de usuario pagaría el timeout completo contra un upstream
muerto y además quemaría el presupuesto de rate limit en llamadas que se sabe que
van a fallar. Con el circuito abierto se falla en microsegundos y el decorador de
caché responde con el último valor conocido.

**Sonda única en half-open.** Se admite una sola sonda a la vez. Sin eso, al
vencer la ventana todas las requests encoladas caen juntas sobre un upstream que
puede seguir muerto, que es justo lo que el breaker debería evitar.

**`stats()` es lectura pura**: no dispara la transición a half-open. Antes, un
scrape de `/metrics` podía transicionar el circuito.

### `resilience/single-flight.ts`

Si 200 usuarios piden la misma zona al mismo tiempo y la caché está fría, sin
esto se disparan 200 llamadas idénticas a la API mock: el rate limit se agota en
un instante y además es trabajo duplicado. Con single-flight sólo la **primera**
llamada viaja; las demás se enganchan a la misma promesa.

Es la defensa más barata contra el *cache stampede* y la que más impacto tiene en
este challenge, porque el recurso escaso no es CPU sino el presupuesto de
requests.

**Detalle crítico:** la promesa se registra en el `Map` **antes** del primer
`await`, para que no exista una ventana en la que dos llamadas concurrentes vean
el `Map` vacío.

---

## Clientes

### `clients/http-alquila-tu-cancha.client.ts`

Adaptador HTTP puro: sólo habla con la API mock, no sabe nada de caché ni de rate
limit. Cambios respecto del original:

- **Keep-alive.** Sin esto Node abre un TCP nuevo por request. Con 60 req/min es
  marginal, pero durante el warm-up y las ráfagas de invalidación evita cientos
  de handshakes.
- **Timeout explícito.** Sin timeout, un upstream colgado retiene la conexión y
  el permiso del rate limiter para siempre.
- **`moment` reemplazado por formateo nativo.** Son ~290 KB en el bundle y creaba
  un objeto por request sólo para imprimir `YYYY-MM-DD`.

### `clients/resilient-alquila-tu-cancha.client.ts`

Orden de las capas y por qué:

1. **Circuit breaker** primero: si el upstream está caído no tiene sentido gastar
   un permiso del presupuesto en fallar.
2. **Rate limiter** segundo.
3. **Retry con jitter** último. El jitter (backoff exponencial con *full jitter*)
   evita que todas las instancias reintenten al mismo tiempo.

Qué se reintenta y qué no:

- 429 y 5xx: sí, es un fallo transitorio del upstream.
- Error de red o timeout: sí.
- 4xx que no sea 429: **no**, es un error del cliente; reintentar sólo quema
  presupuesto.
- Circuito abierto o sin permisos: **no**, reintentar es exactamente lo que esos
  mecanismos existen para evitar.

El backoff **no** se `unref`-ea: sostiene un request en curso.

### `clients/cached-alquila-tu-cancha.client.ts`

Es el corazón de la solución. Pipeline de lectura para cada operación:

```
L1 (proceso)  --hit fresco-->  responder            (~0,01 ms)
     | miss / stale
L2 (Redis)    --hit fresco-->  poblar L1, responder (~0,5 ms)
     | miss / stale
single-flight --> upstream (rate limited + breaker) (300-3000 ms)
```

Reglas de frescura:

- **Hit fresco**: se responde y no se toca el upstream.
- **Hit stale**: se responde ya con el valor viejo y se dispara un refresco en
  background con prioridad baja (*stale-while-revalidate*).
- **Miss total**: se va al upstream; si falla y hay **cualquier** valor guardado
  (aunque esté vencido) se devuelve ese, que es literalmente lo que pide el
  enunciado.

El single-flight envuelve el acceso al upstream y no el acceso a caché: dos
requests concurrentes con caché fría comparten **una sola** llamada al mock.

**Al copiar de L2 al L1 hay que descontar la edad.** Bug encontrado en revisión:
se copiaba con el TTL completo, así que un dato ya stale en L2 renacía "fresco"
en L1 por 60 s. Con el upstream degradado el servicio se quedaba pegado sirviendo
datos viejos sin volver a intentar el refresco, porque nunca se marcaban como
stale.

**El refresco de fondo usa la misma clave del single-flight** que el camino de
miss. Con un prefijo distinto, un refresco de fondo y un miss simultáneo
generaban **dos** llamadas al upstream para el mismo dato.

**`prefetchAvailableSlots` usa `peek`**, no `get`: si la entrada está stale se
descartaría igual y materializar los turnos sería trabajo tirado.

---

## Warm-up

### `warmup/cache-warmer.service.ts`

**Por qué hace falta.** Con invalidación perezosa, el primer usuario después de
un evento paga los 500-3000 ms del upstream. Con ~6 eventos por minuto siempre
hay alguien pagando ese costo.

**Cómo se evita romper el rate limit.** Todo el tráfico de este servicio va con
prioridad `background`, y el limitador tiene un piso reservado. Si el presupuesto
está por debajo del piso, el warmer falla rápido y cede los permisos al tráfico
de usuario. O sea: el warm-up usa sólo el presupuesto ocioso, nunca compite con
una request real.

**Recorrido**: round-robin sobre (zona, club, cancha, día) dentro del horizonte
de 7 días que declara el enunciado, en lotes chicos para no producir picos. El
horizonte se calcula **una vez por tick**: estaba dentro del loop más interno y
con 40 clubes × 20 canchas eran 32.000 objetos `Date` por tick.

---

## Configuración

### `config/configuration.ts`

Toda la configuración sensible a performance se puede tunear por variables de
entorno, porque los valores óptimos dependen del entorno (latencia del upstream,
cantidad de instancias, tamaño de la zona).

**TTLs — la decisión menos intuitiva.** Con invalidación dirigida por eventos, el
TTL **no** es el mecanismo de frescura sino la red de seguridad por si se pierde
un evento. Poner un TTL corto (60 s) mide mal: en el benchmark generaba ~340
refrescos de fondo en 3 minutos contra un presupuesto de 55 requests/min, o sea
consumía todo el presupuesto para releer datos que no habían cambiado, y las
búsquedas reales quedaban esperando permisos. Con TTL de 10 minutos las llamadas
al upstream cayeron de 275 a 27, el p95 bajó de 8,4 s a 250 ms y la correctitud
subió a 900/900.

**Rate limit**: se opera a `limit - headroom` (55 de 60). Ese margen absorbe los
reintentos y el desfasaje de relojes. Superar el límite cuesta un 429; no llegar
al límite sólo cuesta un poco de frescura.

**L1**: es por instancia, así que tiene TTL corto para acotar la ventana de
inconsistencia entre instancias si se perdiera un mensaje de pub/sub.

---

## Compartido

### `shared/concurrency.ts`

`map` con concurrencia acotada, sin dependencias externas (`p-map` son tres
paquetes más en el árbol y acá alcanzan 20 líneas). El resultado preserva el
orden del input: el contrato de `/search` debe ser estable.

**Aborta al primer error.** Si un worker falla, los demás paran. Sin esto
`Promise.all` rechaza pero los workers siguen consumiendo presupuesto del rate
limiter para producir un resultado que ya nadie va a leer.

---

## Controllers

### `controllers/search.controller.ts`

Se reemplazó `moment` por parseo nativo: creaba dos objetos por request sólo para
validar y convertir un `YYYY-MM-DD`.

### `controllers/events.controller.ts`

Responde **202** y publica al bus sin esperar la invalidación: el emisor hace
fire-and-forget y no queremos que un pico de latencia de Redis se traduzca en
eventos perdidos por timeout del lado del mock.

### `controllers/health.controller.ts`

Observabilidad mínima pero suficiente. Si esto va a producción, lo primero que se
pregunta en un incidente es: cuál es el hit rate, cuántos permisos quedan, está
abierto el circuito, se está sirviendo stale. Todo eso se responde con un `GET` y
sin adjuntar un APM.

### `main.ts`

**Sin `ValidationPipe` global a propósito.** La validación la hacen
`ZodValidationPipe` y `UseZodGuard` (nestjs-zod). El `ValidationPipe` de Nest
carga `class-validator`/`class-transformer` de forma *eager* y aborta el proceso
si no están instalados, sin aportar nada sobre DTOs de Zod.

El logger de Fastify en modo verbose imprime una línea por request y en pruebas
de carga se vuelve el cuello de botella (I/O sincrónico a stdout), así que se
apaga en producción.

### `Dockerfile`

`--max-semi-space-size=64` sube el tamaño de la nursery del GC: la solución
genera muchos objetos de vida muy corta (los `Slot` materializados por respuesta)
y una nursery más grande hace que mueran ahí en vez de promoverse al heap viejo.

---

## Tests y benchmarks

### `features/` (Cucumber)

Los unitarios verifican **unidades** (el limitador repone bien, el SoA guarda
bien). Cucumber verifica **casos de uso** en lenguaje de negocio: "dado que la
API está caída, cuando busco disponibilidad, entonces recibo el último dato
conocido". Ese escenario es un requisito del enunciado, no un detalle de
implementación, y conviene que se lea como tal.

En el `World` de Cucumber el L1 se apaga para que los tiempos sean deterministas
(usa `Date.now()` interno y ahí manejamos un reloj virtual). El L1 tiene su
propia batería de tests unitarios.

El doble de la API mock reproduce el detalle clave: el estado `booked` es global
a la cancha y no depende de la fecha, por eso los turnos se indexan por cancha y
no por (cancha, fecha).

### `bench/simulate.mjs`

Reproduce las tres características relevantes del mock leídas de su código: las
latencias exactas, el límite de 60 requests por ventana móvil implementado igual
que el hook `onRequest`, y los eventos aleatorios. Corre con escala temporal 1:50
para que el experimento termine en segundos; la lógica asíncrona es la real, sólo
se comprime el tiempo. Los componentes no triviales son los **módulos reales de
`src/`**, no copias.

**Llegadas pautadas, no ráfaga.** Tirar 200 búsquedas de golpe sería un
experimento sin sentido: pedirían ~350 claves distintas cuando el presupuesto es
de 60 requests por minuto, o sea el resultado estaría determinado por la física
del límite y no por el diseño de la caché. También se evita el bucle cerrado de N
workers, que esconde la degradación (*coordinated omission*).

**Warm-up previo.** El servicio real arranca con `CacheWarmer` poblando la caché
antes de recibir tráfico. Sin esa fase se estaría midiendo el arranque en frío
—que ya se mide en el escenario 1— y no el régimen permanente.

**Se mide correctitud, no sólo latencia.** Cada respuesta se compara contra la
verdad del simulador en el instante en que se emitió, clasificándola en exacta,
desactualizada o incompleta. Una caché rápida que devuelve basura no sirve.

### `bench/selftest.mjs`

Existe para poder validar los invariantes críticos en un entorno sin dependencias
instaladas, y para correr propiedades con muchas más iteraciones de las que tiene
sentido meter en un unit test (20.000 operaciones sobre el SoA, 200.000 pasos
sobre el limitador).

### `bench/ts-resolver.mjs`

Node 22 sabe borrar los tipos (`--experimental-strip-types`) pero exige la
extensión explícita en los imports ESM. El código de `src/` usa imports sin
extensión (lo normal en TypeScript), así que este hook prueba agregar `.ts` antes
de dar por perdido el módulo. Sólo lo usan los benchmarks: la app se compila con
`nest build` como siempre.

### `bench/verify-against-mock.mjs`

El enunciado provee `/test?placeId&date` que devuelve la disponibilidad tal como
debería devolverla la API principal. No se puede usar para **resolver** el
desafío, pero sí para **comprobarlo**. Compara clave por clave y muestra la
primera diferencia real en vez de un diff gigante de JSON. Tolera reintentos
porque entre ambas lecturas puede haber ocurrido un evento.

### `bench/load-test.mjs`

Genera tráfico con tasa de llegada constante (proceso de llegadas, no "todos de
una"): medir con un bucle cerrado de N workers da números lindos pero mentirosos,
porque cuando el servicio se pone lento el generador automáticamente baja la
carga y esconde el problema. Consume el body de la respuesta: sin eso la latencia
medida ignora el tiempo de transferencia, que con respuestas de cientos de KB no
es despreciable.
