# DELIVERY MASTER 0.2

Aplicación local independiente para administración básica de SPEED ARROW.

## Ejecutar en Termux
1. Descomprime el ZIP en una carpeta nueva.
2. Entra a `DELIVERY_MASTER_0_2`.
3. Ejecuta `python -m http.server 8081`.
4. Abre `http://localhost:8081`.

No requiere npm, Docker, credenciales ni servicios externos.

## Funciones implementadas
- Pedidos: alta, edición, búsqueda, filtro, estados permitidos y asignación de repartidor.
- Repartidores: alta, edición, activación/suspensión y disponibilidad.
- Comercios: alta y edición.
- Vehículos: alta y edición.
- Despacho: cola basada en pedidos listos/asignados/en ruta.
- Reasignación local: al registrar el rechazo de una asignación, busca otro repartidor activo con vehículo operativo y menos de dos pedidos activos; prioriza menor carga y desempata por ID.
- Capacidad inicial: máximo dos pedidos activos por repartidor en la selección y reasignación.
- Actividad: bitácora local.
- Respaldo: exportar e importar JSON.
- Persistencia: localStorage del navegador.

## Restricciones
- Persistencia solo en este navegador/perfil del dispositivo; no sincroniza entre dispositivos.
- La reasignación todavía se dispara desde el panel MASTER mediante confirmación; no recibe aún cancelaciones desde la app RIDER.
- No hay backend, autenticación, autorización multiusuario, GPS, mapas reales, cálculo de rutas ni notificaciones push. La selección no puede medir cercanía ni ETA.
- Datos iniciales de ejemplo, editables y reemplazables.
- No usar para operación comercial real ni manejar datos sensibles hasta implementar seguridad, servidor, respaldos y pruebas.

## Pruebas locales
Ejecutar con Node.js: `node --experimental-default-type=module test-domain.mjs`.

## Máquina de estados
Pendiente → Aceptado → En preparación → Listo → Repartidor asignado → Recolectado → En camino → Entregado.
Cancelación permitida antes de recolectar; después de recolectar no se permite cancelar desde esta versión.
- Motor inteligente Nivel 1: recomendaciones preliminares para pedidos listos sin asignar, ordenadas por carga activa y elegibilidad. No modifica pedidos.
- Especificación del motor: `docs/SMART_DISPATCH_SPEC.md`.
- Evaluador preliminar de agrupación: `src/grouping.js` valida coordenadas, capacidad, vehículo, compatibilidad, secuencia, distancia adicional y demora usando un evaluador de rutas externo. Solo propone; no asigna.
- Pruebas: `node --experimental-default-type=module test-domain.mjs`, `node --experimental-default-type=module test-smart-dispatch.mjs` y `node --experimental-default-type=module test-grouping.mjs`.

## Adaptador de rutas (incremento actual)
`src/route-adapter.js` ofrece un adaptador configurable para una API compatible con OSRM y un evaluador de secuencias de recogida/entrega. No se configura ningún proveedor por defecto. Requiere coordenadas verificadas y una función explícita de compatibilidad de vehículo/carga; de lo contrario rechaza la propuesta. No realiza asignaciones ni modifica pedidos.

Pruebas locales (Node.js):
```bash
node test-domain.mjs
node test-smart-dispatch.mjs
node test-grouping.mjs
node test-route-adapter.mjs
```

### Coordenadas para el motor de rutas
En Comercios captura latitud/longitud del punto de recogida; en cada pedido captura las coordenadas del destino; en Repartidores puedes registrar una última posición manual. Los pares se validan y permanecen vacíos si no se conocen. No uses valores aproximados: el evaluador de rutas necesita coordenadas verificadas. La posición manual no es GPS en tiempo real.

### Evaluación preliminar de agrupaciones
El Centro de despacho ahora muestra combinaciones de dos pedidos listos y sin asignar, junto con los datos que faltan para evaluar cada una. Es una lista de preparación, no una propuesta de ruta: el proveedor de rutas sigue sin configurarse y no se calculan métricas ni se realizan asignaciones automáticas.


### Configuración del proveedor de rutas
En Centro de despacho puedes guardar la URL base de un servicio OSRM compatible, perfil de movilidad y límite conservador de demora. Esta acción solo guarda configuración local; no realiza llamadas externas ni asigna pedidos. Consulta `docs/ROUTE_PROVIDER_CONTRACT.md`.

### Prueba real de conectividad del proveedor (incremento actual)
En Centro de despacho, el botón **Probar conexión real** consulta el endpoint configurado para una ruta de diagnóstico de tres puntos: posición reportada del repartidor → origen del comercio → destino del pedido listo. Requiere coordenadas capturadas y un proveedor OSRM compatible accesible desde el navegador (incluyendo CORS). Muestra distancia y duración devueltas por el servicio y registra el resultado en Actividad. Esta prueba no constituye una evaluación de agrupación, no valida capacidad de carga y no asigna pedidos.

Las coordenadas se normalizan en propiedades estructuradas (`currentCoordinates`, `originCoordinates`, `destinationCoordinates`) para que los siguientes componentes consuman un formato común. Los registros anteriores conservan sus campos numéricos y pueden requerir volver a guardar coordenadas para normalizarlos.

### Evaluación integrada de agrupaciones con rutas reales (incremento actual)
`src/live-grouping.js` conecta el evaluador de agrupaciones con el proveedor OSRM configurado. Compara la ruta base y la ruta con ambos pedidos, y devuelve una propuesta con métricas y secuencia. Requiere `loadUnits` numérico en cada pedido y `maxLoadUnits` numérico en el vehículo; si faltan, rechaza la evaluación sin suponer capacidades a partir de etiquetas como “Ligera” o “Mediana”. El resultado exige aprobación del operador y nunca modifica ni asigna pedidos. Esta función todavía no está conectada a botones del panel ni persiste propuestas.

Prueba adicional: `node --experimental-default-type=module test-live-grouping.mjs`.

### Centro operativo de agrupaciones (incremento actual)
El Centro de despacho conecta ahora `src/live-grouping.js` con acciones de interfaz para evaluar pares de pedidos listos y seleccionar un repartidor elegible con posición reportada. Los pedidos requieren `loadUnits` numérico y el vehículo `maxLoadUnits` numérico; esos datos se capturan en los formularios. La evaluación consulta el proveedor de rutas configurado y presenta distancia/duración adicionales, secuencia y resultado de compatibilidad. El operador puede aprobar o rechazar; antes de aprobar, el sistema vuelve a consultar la ruta y valida de nuevo estados, capacidad y disponibilidad. Si se aprueba, ambos pedidos pasan a `assigned` para el mismo repartidor y se registra la acción en Actividad.

La demora de pedidos existentes sigue siendo una estimación conservadora basada en el incremento total de duración, no ETA individual por parada. El sistema usa coordenadas manuales reportadas, no GPS vivo. La aprobación se ejecuta en almacenamiento local del navegador, sin backend ni control de concurrencia multiusuario; por tanto, este módulo es de validación/piloto y no habilita operación autónoma de producción.

Pruebas: ejecutar todos los archivos `test-*.mjs` desde la carpeta del proyecto. La suite actual cubre dominio, despacho inteligente, agrupación segura, adaptador de rutas, configuración, diagnóstico y evaluación integrada.

### Notificaciones
La versión incorpora un centro de notificaciones local con bandejas lógicas para operador y repartidor. Los registros se guardan en el navegador y se incluyen en el respaldo JSON. No hay envío push ni sincronización entre dispositivos.

## App del repartidor · demostración local

La vista **App del repartidor** permite seleccionar un perfil activo, consultar sus pedidos asignados y simular la aceptación o el rechazo de una asignación. La aceptación registra `riderResponse: "accepted"` y genera una notificación local al operador. El rechazo conserva el pedido del cliente y ejecuta la lógica local de reasignación existente; si no hay candidato, el pedido vuelve a la cola de listos.

Esta pantalla es un simulador dentro del mismo navegador, no una aplicación móvil conectada. No autentica repartidores, no sincroniza dispositivos y no entrega notificaciones push. Para producción se requiere API/backend con autorización por identidad, persistencia transaccional, control de concurrencia e integración push.


### Bandeja de sincronización (incremento actual)

Las asignaciones manuales, aceptaciones/rechazos del repartidor y cambios de estado generan eventos idempotentes en `syncOutbox`. La nueva vista **Sincronización** muestra la cola y exporta un lote `jazbelx.delivery.sync-batch.v1` para integración backend. La cola conserva estados pending/failed/acknowledged y metadatos de intentos. En esta versión no se hacen llamadas de red ni se guardan credenciales; el backend debe autenticar al actor, validar transiciones y aplicar idempotencia. Contrato: `docs/SYNC_OUTBOX_CONTRACT.md`.

## Backend Supabase · primera fase (sin conectar producción)

Se añade `supabase/migrations/202611280001_delivery_sync_identity.sql` y la Edge Function `delivery-sync-ingest`. Esta fase define identidades de operador/repartidor y recepción autenticada e idempotente de eventos. Requiere configurar usuarios y secretos en un proyecto Supabase de desarrollo; no contiene credenciales ni se ha desplegado. El frontend local todavía no envía eventos. La función solo registra el evento y no cambia pedidos ni asignaciones. Consulta `docs/BACKEND_BOOTSTRAP.md` antes de configurar el backend.

Prueba adicional local: `node --experimental-default-type=module test-backend-contract.mjs`.

## Backend transaccional de despacho · segunda fase (sin desplegar)

Se añade `supabase/migrations/202611280002_delivery_transactional_dispatch.sql` y la Edge Function `delivery-dispatch-command`. El modelo centraliza pedidos, presencia de repartidores, asignaciones, comandos idempotentes y auditoría. La asignación bloquea el pedido y la presencia del repartidor dentro de una transacción, comprueba identidad activa y respeta el máximo de dos asignaciones vivas. El rechazo autenticado libera la asignación y devuelve el pedido del cliente a `ready`, sin cancelarlo.

La Edge Function valida JWT y membresía antes de llamar RPCs `SECURITY INVOKER`; solo `service_role` puede ejecutarlas y la clave privilegiada permanece en el servidor. Las tablas tienen RLS y no conceden acceso directo a `anon` ni `authenticated`. El módulo todavía no está desplegado ni conectado a la interfaz. Tampoco ejecuta búsqueda automática del siguiente repartidor, GPS, realtime o push. Antes de operación real deben realizarse pruebas DB/RLS y concurrencia en un proyecto Supabase de desarrollo.

Guía: `docs/TRANSACTIONAL_DISPATCH.md`. Contrato estático local: `node test-transactional-dispatch-contract.mjs`.


### Preliminary reassignment candidates
The `delivery-next-candidates` Edge Function returns a read-only shortlist after an order is returned to `ready`. It excludes the rejecting rider, requires active rider membership, ranks by current live workload (lower first), and enforces fewer than two active assignments. It does not assign automatically: vehicle capacity, GPS freshness, route compatibility, ETA and delivery windows are not represented in the current authoritative schema. See `docs/NEXT_CANDIDATES.md`.


## Assignment offers

See `docs/ASSIGNMENT_OFFERS.md` for the sequential, time-limited rider offer contract and development deployment boundary.


## Automatic offers and push

See `docs/AUTOMATIC_OFFERS_AND_PUSH.md` for the reviewed candidate queue, scheduled offer expiry, Web Push setup, and development deployment procedure.


The scheduled dispatch worker and Web Push infrastructure are defined in migration `202611280004` and `docs/AUTOMATIC_OFFERS_AND_PUSH.md`. Rejection advances immediately through the operator-reviewed candidate queue; expiry advances through the same queue via Cron.

## Panel local de secuencias de despacho (0.2)

El Centro de despacho incluye ahora una preparación local de secuencias: selecciona hasta tres candidatos ordenados, registra proveedor/referencia, distancia y duración, y exige confirmación explícita de revisión de ruta y compatibilidad de vehículo antes de crear la primera oferta. La primera oferta se asigna en modo local y queda visible en el seguimiento; aceptación cierra la secuencia y rechazo avanza al siguiente candidato elegible sin cancelar el pedido del cliente. El TTL de demostración es de 45 segundos; el operador puede simular vencimiento desde el panel después de ese plazo.

**Límite importante:** estas verificaciones son declaraciones registradas por el operador, no consultas automáticas a GPS, mapas, ETA ni telemetría del vehículo. La UI permanece en almacenamiento local y no llama a Supabase. La secuencia se incluye en el respaldo JSON como `dispatchPlans`.

### Publicación de secuencias remotas

En Centro de despacho, tras configurar Supabase y verificar una sesión de operador, cada secuencia local ofrece la acción **Enviar secuencia a Supabase**. El operador debe introducir los IDs remotos reales de pedido y repartidores; el cliente crea la cola revisada y la primera oferta. Esta acción no modifica los registros locales ni habilita la bandeja remota del repartidor. Requiere migraciones y Edge Functions ya desplegadas en un entorno de desarrollo. Ver `docs/REMOTE_OFFER_API.md`.


## Bandeja remota autenticada del repartidor

La vista App del repartidor ahora separa la simulación local de las ofertas remotas. Con una sesión JWT de un usuario cuya membership activa sea `rider`, puede consultar ofertas pendientes y responder aceptar/rechazar. La identidad y el `rider_id` se derivan en la Edge Function; el navegador no puede elegir a qué repartidor consultar. La bandeja remota no se considera funcional hasta desplegar la función y probarla en un proyecto Supabase de desarrollo con usuarios/memberships reales.

## Revisión administrativa de solicitudes SPEED ARROW

La interfaz incluye ahora un acceso administrativo mediante correo/contraseña de Supabase Auth, consulta de solicitudes por estado y acciones para aprobar o rechazar solicitudes. La contraseña no se persiste; el access token permanece únicamente en memoria de la pestaña. El servidor valida el rol `platform_owner` o `platform_admin` mediante las RPC `admin_list_rider_applications` y `admin_review_rider_application`.

**Estado de integración:** cliente y panel visual integrados y con pruebas de contrato locales. La migración `202611290001_speed_arrow_admin_rider_review.sql` sigue preparada pero NO aplicada en Supabase. Hasta aplicar esa migración, las RPC administrativas no estarán disponibles y el panel mostrará el error del servidor. No se ha ejecutado una prueba E2E de inicio de sesión desde navegador ni una revisión real de solicitudes.


## Estado administrativo (29 nov 2026)

- Migración `202611290001_speed_arrow_admin_rider_review` aplicada al proyecto Supabase `vznwhugakgeqxruhjldn`.
- RPCs `admin_list_rider_applications` y `admin_review_rider_application` verificadas en base de datos.
- `anon` no tiene EXECUTE; `authenticated` sí. Ambas funciones se limitan a `app_private.operator_org_id()` y exigen rol `platform_owner` o `platform_admin`.
- La prueba de sesión real desde navegador/app sigue pendiente; no se han creado solicitudes de prueba ni repartidores reales.


## Mapa operativo en vivo · 29 nov 2026

- El portal del repartidor incluye un mapa Mapbox GL JS con posición GPS del dispositivo, punto de recogida, destino y ruta calculada por Mapbox Directions para la primera oferta pendiente. El repartidor debe estar aprobado, conectado y conceder permiso de ubicación.
- La posición se envía a `POST /functions/v1/rider-location` como JWT autenticado. El endpoint deriva el perfil desde `auth.uid()`; no acepta un `rider_id` enviado por el navegador.
- El panel administrativo consulta `GET /functions/v1/rider-location`. La función valida el rol mediante `admin_list_rider_applications('approved')` y devuelve únicamente posiciones recientes de los IDs aprobados dentro del ámbito de la organización. El mapa muestra repartidores, recogidas, destinos y rutas de pedidos activos.
- Las ubicaciones con más de 120 segundos no se muestran como actuales. Al desconectarse el repartidor deja de publicarse GPS.
- Persistencia: tabla `rider_live_locations`, RLS activado, sin permisos para `anon` ni `authenticated`; acceso únicamente mediante Edge Function con `service_role`.
- Mapas base, geocodificación y rutas: Mapbox GL JS, Mapbox Geocoding y Mapbox Directions. El token público se solicita una vez al abrir el mapa y se guarda en una cookie compartida por los subdominios `*.ofertzone.com` del navegador; no se incluye en el repositorio. La ruta es orientativa y no sustituye una navegación turn-by-turn.
- Migración `202611290004_speed_arrow_live_rider_locations.sql` aplicada al proyecto SPEED ARROW `vznwhugakgeqxruhjldn`; Edge Function `rider-location` desplegada ACTIVE con `verify_jwt=true`.
- La integración de interfaz está en `main`. Falta comprobarla en navegador con una cuenta real de repartidor aprobado y otra de administrador; hasta esa prueba no se declara validada end-to-end.
