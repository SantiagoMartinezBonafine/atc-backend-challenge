# language: es
Característica: Invalidación de caché dirigida por eventos
  Como responsable del servicio
  quiero que cada evento invalide exactamente lo que dejó de ser verdad
  para servir datos frescos sin gastar el presupuesto de 60 requests por minuto.

  Antecedentes:
    Dado que la zona "zona-1" tiene los clubes 1, 2 y 3
    Y que cada club tiene 5 canchas
    Y que cada cancha tiene 12 turnos disponibles
    Y que ya busqué disponibilidad en la zona "zona-1" para el "2022-08-25"
    Y que ya busqué disponibilidad en la zona "zona-1" para el "2022-08-26"

  Escenario: Se ocupa un lugar en una cancha
    Cuando llega el evento "booking_created" para el club 1 cancha 1
    Entonces la disponibilidad cacheada del club 1 cancha 1 quedó invalidada para todas las fechas
    Y la disponibilidad cacheada del club 1 cancha 2 sigue en caché
    Y la información estática del club 1 sigue en caché

  Escenario: Se libera un lugar en una cancha
    Cuando llega el evento "booking_cancelled" para el club 2 cancha 3
    Entonces la disponibilidad cacheada del club 2 cancha 3 quedó invalidada para todas las fechas

  Escenario: Después de una reserva la siguiente búsqueda trae el dato nuevo
    Dado que la cancha 1 del club 1 pasa a tener 11 turnos disponibles
    Cuando llega el evento "booking_created" para el club 1 cancha 1
    Y busco disponibilidad en la zona "zona-1" para el "2022-08-25"
    Entonces la cancha 1 del club 1 trae 11 turnos

  Escenario: Si la API está caída al momento del evento, se sirve el dato viejo
    Dado que la cancha 1 del club 1 pasa a tener 11 turnos disponibles
    Cuando llega el evento "booking_created" para el club 1 cancha 1
    Y que la API de ATC está caída
    Y busco disponibilidad en la zona "zona-1" para el "2022-08-25"
    Entonces la cancha 1 del club 1 trae 12 turnos

  Escenario: Cambio de horario de apertura del club
    Cuando llega el evento "club_updated" para el club 1 con los campos "openhours"
    Entonces la disponibilidad cacheada del club 1 cancha 1 quedó invalidada para todas las fechas
    Y la disponibilidad cacheada del club 1 cancha 5 quedó invalidada para todas las fechas
    Y la disponibilidad cacheada del club 2 cancha 1 sigue en caché

  Escenario: Cambio de logo del club (no afecta la disponibilidad)
    Cuando llega el evento "club_updated" para el club 1 con los campos "logo_url,background_url"
    Entonces la disponibilidad cacheada del club 1 cancha 1 sigue en caché
    Y la información estática de la zona "zona-1" quedó invalidada

  Escenario: Cambio de nombre de una cancha
    Cuando llega el evento "court_updated" para el club 1 cancha 1 con los campos "name"
    Entonces la lista de canchas del club 1 quedó invalidada
    Y la disponibilidad cacheada del club 1 cancha 1 sigue en caché

  Escenario: Evento sin campos modificados
    Cuando llega el evento "club_updated" para el club 1 con los campos ""
    Entonces no se invalidó ninguna clave
