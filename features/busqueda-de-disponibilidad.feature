# language: es
Característica: Búsqueda de disponibilidad
  Como usuario de Alquila Tu Cancha
  quiero consultar la disponibilidad de una zona para una fecha
  para poder reservar una cancha rápido y con información actualizada.

  Antecedentes:
    Dado que la zona "ChIJW9fXNZNTtpURV6VYAumGQOw" tiene los clubes 1, 2 y 3
    Y que cada club tiene 5 canchas
    Y que cada cancha tiene 12 turnos disponibles

  Escenario: Primera búsqueda con la caché fría
    Cuando busco disponibilidad en la zona "ChIJW9fXNZNTtpURV6VYAumGQOw" para el "2022-08-25"
    Entonces recibo 3 clubes
    Y cada club trae 5 canchas con 12 turnos
    Y la API de ATC recibió 19 llamadas

  Escenario: La segunda búsqueda idéntica no toca la API de ATC
    Dado que ya busqué disponibilidad en la zona "ChIJW9fXNZNTtpURV6VYAumGQOw" para el "2022-08-25"
    Cuando busco disponibilidad en la zona "ChIJW9fXNZNTtpURV6VYAumGQOw" para el "2022-08-25"
    Entonces la API de ATC no recibió ninguna llamada nueva
    Y recibo 3 clubes

  Escenario: 50 usuarios buscan lo mismo al mismo tiempo con la caché fría
    Cuando 50 usuarios buscan disponibilidad en la zona "ChIJW9fXNZNTtpURV6VYAumGQOw" para el "2022-08-25" a la vez
    Entonces la API de ATC recibió 19 llamadas
    Y las 50 respuestas son idénticas

  Escenario: Fechas distintas se cachean por separado
    Dado que ya busqué disponibilidad en la zona "ChIJW9fXNZNTtpURV6VYAumGQOw" para el "2022-08-25"
    Cuando busco disponibilidad en la zona "ChIJW9fXNZNTtpURV6VYAumGQOw" para el "2022-08-26"
    Entonces la API de ATC recibió 15 llamadas nuevas

  Escenario: Una zona sin clubes devuelve una lista vacía sin consultar canchas
    Cuando busco disponibilidad en la zona "zona-inexistente" para el "2022-08-25"
    Entonces recibo 0 clubes
    Y la API de ATC recibió 1 llamada
