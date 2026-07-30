# language: es
Característica: Resiliencia frente a una API de ATC degradada
  Como usuario
  quiero recibir siempre una respuesta
  aunque la fuente de verdad esté caída o limitada,
  porque un dato desactualizado es más útil que un error.

  Antecedentes:
    Dado que la zona "zona-1" tiene los clubes 1, 2 y 3
    Y que cada club tiene 5 canchas
    Y que cada cancha tiene 12 turnos disponibles

  Escenario: La API de ATC se cae después de la primera búsqueda
    Dado que ya busqué disponibilidad en la zona "zona-1" para el "2022-08-25"
    Y que la API de ATC está caída
    Y que venció el TTL de la caché
    Cuando busco disponibilidad en la zona "zona-1" para el "2022-08-25"
    Entonces recibo 3 clubes
    Y cada club trae 5 canchas con 12 turnos

  Escenario: La API de ATC está caída y nunca hubo datos
    Dado que la API de ATC está caída
    Cuando busco disponibilidad en la zona "zona-1" para el "2022-08-25"
    Entonces la búsqueda falla

  Escenario: Falla una sola cancha y el resto de la respuesta se sirve igual
    Dado que la cancha 3 del club 1 falla al consultar su disponibilidad
    Cuando busco disponibilidad en la zona "zona-1" para el "2022-08-25"
    Entonces recibo 3 clubes
    Y la cancha 3 del club 1 trae 0 turnos
    Y la cancha 4 del club 1 trae 12 turnos

  Escenario: El circuito se abre tras varios fallos seguidos
    Dado que la API de ATC está caída
    Cuando intento buscar disponibilidad 6 veces
    Entonces el circuito quedó abierto
    Y la API de ATC dejó de recibir llamadas
