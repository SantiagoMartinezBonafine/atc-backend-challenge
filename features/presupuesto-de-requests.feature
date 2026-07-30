# language: es
Característica: Respetar el límite de 60 requests por minuto
  Como responsable del servicio
  quiero que la API principal nunca exceda el presupuesto de la API de ATC
  para no recibir 429 y degradar a todos los usuarios.

  Antecedentes:
    Dado que la zona "zona-1" tiene los clubes 1, 2 y 3
    Y que cada club tiene 5 canchas
    Y que cada cancha tiene 12 turnos disponibles
    Y que el limitador permite 10 requests por minuto con 5 reservados para usuarios

  Escenario: Una ráfaga de búsquedas distintas nunca supera el presupuesto
    Cuando 20 usuarios buscan disponibilidad en zonas distintas a la vez
    Entonces la API de ATC recibió como máximo 10 llamadas

  Escenario: El tráfico de fondo cede el presupuesto al tráfico de usuario
    Dado que quedan 5 tokens disponibles
    Cuando el warm-up intenta refrescar la caché
    Entonces el refresco de fondo se descarta
    Y una búsqueda de usuario sí obtiene presupuesto
