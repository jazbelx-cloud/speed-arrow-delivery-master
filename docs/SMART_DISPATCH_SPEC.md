# SMART DISPATCH ENGINE 0.3

## Objetivo
Optimizar entregas mediante asignaciones compatibles, agrupación de pedidos y ajustes de secuencia sin perjudicar compromisos de entrega.

## Autonomía progresiva
- Nivel 1: analizar y recomendar.
- Nivel 2: asignar pedidos compatibles.
- Nivel 3: optimizar secuencias de ruta.
- Nivel 4: reasignar bajo reglas estrictas.
- Nivel 5: optimización continua con auditoría.

Las acciones críticas deben poder limitarse desde la configuración del operador.

## Capacidad múltiple
- Máximo inicial: 2 pedidos activos por repartidor.
- No combinar pedidos incompatibles.
- Evaluar distancia, dirección, tiempo y secuencia.
- No retrasar indebidamente pedidos existentes.
- Respetar capacidad y tipo de vehículo.

## Recogida oportunista
Evaluar pedidos disponibles cuando un repartidor se dirige a un comercio, espera un pedido, se encuentra cerca o circula por una zona con nuevos pedidos. Solo recomendar o asignar cuando la desviación, ETA, vehículo, conflictos y capacidad sean aceptables.

## Notificaciones y auditoría
Registrar nuevo pedido detectado para agrupación, pedido adicional asignado, cambio de secuencia, cambio de repartidor, reasignación, rechazo de propuesta y conflicto de capacidad/tiempo. Cada evento debe incluir fecha/hora, pedidos afectados, repartidor, acción, motivo y resultado.

## Seguridad
- Toda decisión automática debe ser trazable.
- Evitar asignaciones duplicadas y conflictos entre pedidos simultáneos.
- Mantener historial de cambios.
- No ejecutar acciones si faltan datos esenciales.

## Estado real de DELIVERY MASTER 0.2
**Implementado localmente:** Nivel 1 preliminar. El panel de despacho recomienda candidatos para pedidos `ready` sin asignar, ordenando por menor carga activa y aplicando perfil activo, estado de vehículo y límite de dos pedidos activos. La recomendación no modifica pedidos ni asigna repartidores.

**No implementado:** agrupación efectiva, compatibilidad geográfica, cálculo de distancia, ETA, secuencia de ruta, GPS, notificaciones push, asignación automática y optimización continua.

**Limitación de datos:** los registros actuales contienen destino como texto, sin coordenadas ni tiempos estimados. Por seguridad operativa, el motor no declara compatibles dos destinos ni calcula cercanía a partir de texto.

## Próximas dependencias
1. Incorporar coordenadas verificadas de comercios, destinos y repartidores.
2. Integrar proveedor de rutas y ETA.
3. Definir ventanas/compromisos de entrega y carga por vehículo.
4. Implementar agrupación como propuesta revisable, con rechazo y auditoría.
5. Subir autonomía por nivel solo después de pruebas de conflicto y concurrencia.

## Agrupación segura — evaluador preliminar
Se agregó `src/grouping.js` con `evaluateGroupingCandidate`. La función solo genera una propuesta cuando recibe dos pedidos listos sin asignar, coordenadas válidas, repartidor y vehículo operativo, capacidad disponible y un `routeEvaluator` externo que entregue métricas completas. Rechaza propuestas que excedan por defecto 1,500 m de distancia adicional o 300 s de demora máxima a pedidos existentes. Los límites pueden configurarse al invocar la función.

**No asigna ni modifica pedidos.** Toda propuesta aceptada conserva `requiresOperatorApproval: true` y `autonomousAssignment: false`. Sin coordenadas o proveedor de rutas, la propuesta se rechaza de forma explícita. No se ha conectado todavía un proveedor real ni se presenta agrupación operativa en la interfaz.

## Adaptador de rutas — siguiente incremento técnico
Se agregó `src/route-adapter.js` con dos piezas:
- `createOsrmRouteProvider({baseUrl, fetchImpl, profile})`: cliente configurable para un endpoint compatible con OSRM Route API. No fija un proveedor ni una URL pública por defecto.
- `createRouteGroupingEvaluator({routeProvider, vehicleCompatibility, maxExistingOrderDelaySeconds})`: compara la ruta base de pedidos activos con secuencias alternativas que incorporan dos pedidos, respetando recogida antes de entrega.

El adaptador exige coordenadas verificadas del repartidor, recogidas y destinos, y una función explícita de compatibilidad de carga/vehículo. Si falta cualquiera de esos datos, rechaza la propuesta. No modifica pedidos ni asigna repartidores. La demora sobre pedidos existentes se estima conservadoramente con el incremento total de duración; antes de autonomía automática debe sustituirse por ETA por parada y ventanas comprometidas verificadas.

**Estado:** adaptador implementado y probado con respuestas simuladas. No hay proveedor real configurado, GPS, coordenadas reales ni integración de producción. El endpoint OSRM-compatible debe configurarse y verificarse por el operador.

## Registro de coordenadas verificadas — incremento siguiente
La interfaz ahora permite capturar manualmente:
- Latitud y longitud del comercio (origen habitual).
- Latitud y longitud del destino en cada pedido.
- Última latitud y longitud reportada para el repartidor.

Los pares se validan juntos y contra rangos geográficos (latitud −90 a 90; longitud −180 a 180). Los valores vacíos se conservan como `null`; no se inventan coordenadas a partir de una dirección. En pedidos nuevos se copia la coordenada del comercio como origen del pedido en ese momento.

La posición del repartidor es un dato manual, no GPS en vivo. Estos campos preparan el modelo de datos para el evaluador de rutas, pero todavía no conectan el evaluador con la pantalla de despacho ni habilitan agrupación o asignación automática. La actividad sigue siendo un registro local; no son notificaciones push.

## Centro de evaluación de agrupaciones (interfaz preliminar)
La vista de despacho identifica pares de pedidos `ready` sin asignar y muestra los requisitos faltantes para evaluarlos: coordenadas de origen de ambos comercios, coordenadas de ambos destinos y posición reportada de un repartidor elegible. La interfaz marca las combinaciones como pendientes y deja explícito que el proveedor de rutas aún no está configurado. Esta pantalla no calcula distancias/ETA, no aprueba propuestas y no asigna pedidos. La aprobación de agrupaciones queda deshabilitada hasta conectar un proveedor verificable y completar la evaluación de carga, secuencia y demora.

## Integración de evaluación y aprobación en el panel
El Centro de despacho presenta acciones por combinación de pedidos y repartidor elegible. La acción de evaluar llama al orquestador de rutas real y muestra las métricas devueltas. La aprobación exige una segunda evaluación y una comprobación local de estados, disponibilidad y capacidad; solo tras confirmación explícita asigna ambos pedidos al repartidor y registra actividad. No se permite la asignación autónoma.

Limitaciones: coordenadas manuales; no hay GPS en vivo; la demora de pedidos existentes es una aproximación conservadora basada en incremento total de duración; persistencia local sin transacciones ni concurrencia multiusuario. No usar como despacho autónomo de producción.

## Notificaciones locales (incremento actual)

El cliente mantiene una bandeja local de notificaciones con destinatarios lógicos `operator` y `rider`, marca de lectura, deduplicación por evento/destinatario y retención máxima de 500 registros. Se generan avisos al asignar, registrar rechazo/reasignación y cambiar estados. Esto solo registra avisos dentro del almacenamiento local del navegador: no envía push, SMS, WhatsApp ni mensajes a dispositivos de repartidores. Para ello se requiere backend autenticado, entrega fiable, permisos y tokens de dispositivo, reintentos y auditoría del proveedor.

## Respuesta del repartidor (simulación local)

La versión actual añade una bandeja de demostración para que el operador seleccione un perfil de repartidor y simule aceptación o rechazo. Las respuestas se auditan en actividad y la aceptación genera aviso local al operador. El rechazo invoca la reasignación local sin cancelar el pedido del cliente. No es un canal de comunicación entre dispositivos ni constituye autenticación real. La versión productiva deberá aplicar autorización por repartidor, idempotencia y transacciones en backend para evitar dobles respuestas o asignaciones concurrentes.
