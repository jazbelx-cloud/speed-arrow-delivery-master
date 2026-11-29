# Backend bootstrap · Supabase (fase de identidad y recepción)

## Alcance de esta entrega

Esta carpeta añade el primer esqueleto de backend para DELIVERY MASTER:

- `delivery_memberships` vincula una identidad de Supabase Auth con `admin`, `operator` o `rider` y, para repartidores, con su `rider_id` interno.
- `delivery_sync_events` recibe eventos con clave idempotente `event_id`.
- `delivery-sync-ingest` exige JWT válido, consulta la membresía del usuario autenticado y deriva el actor desde esa identidad verificada. No confía en `actorType` ni `actorId` enviados por el navegador.
- El evento duplicado no crea una segunda fila.
- Las tablas tienen RLS; el cliente no obtiene permisos directos de escritura sobre el registro de eventos. La clave privilegiada solo se usa dentro de la Edge Function.

**Límite funcional deliberado:** el endpoint recibe y registra eventos, pero todavía NO modifica el pedido autoritativo, NO ejecuta asignaciones/reasignaciones, NO valida la versión de un pedido ni resuelve concurrencia de despacho. Tampoco se ha conectado la interfaz local a este endpoint. Esta etapa no habilita operación real.

## Preparación en un proyecto Supabase de desarrollo

1. Crear/seleccionar un proyecto de desarrollo separado del proyecto de producción.
2. Revisar `supabase/migrations/202611280001_delivery_sync_identity.sql` con el administrador de la base y aplicarla primero en desarrollo.
3. Crear usuarios en Supabase Auth para operadores y repartidores.
4. Insertar las filas de `public.delivery_memberships` desde un canal administrativo seguro. No habilitar registro público de roles ni permitir que el propio usuario se asigne `admin`/`operator`.
5. Configurar los secretos de la Edge Function desde el entorno Supabase: `SUPABASE_URL`, `SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY`. La clave service role nunca debe estar en el navegador, ZIP público o `localStorage`.
6. Desplegar `delivery-sync-ingest` con `verify_jwt = true` (configuración incluida).
7. Probar primero con usuarios de prueba: sin JWT, JWT sin membresía, rider con `rider_id` distinto, operador y evento repetido.

## Contrato HTTP

`POST /functions/v1/delivery-sync-ingest`

Headers:
- `Authorization: Bearer <Supabase user access token>`
- `apikey: <publishable/anon key del proyecto>`
- `Content-Type: application/json`

Body: lote `jazbelx.delivery.sync-batch.v1`, entre 1 y 100 eventos, máximo 256 KB. Los tipos permitidos son los cuatro definidos en `src/sync-outbox.js`.

Respuesta:
- `accepted`: IDs insertados por primera vez.
- `duplicates`: IDs que ya existían y no se insertaron otra vez.
- `rejected`: eventos que no corresponden al rol/identidad.

La identidad de auditoría (`actor_user_id`, rol y `actor_rider_id`) se obtiene de Auth + membresía del servidor, nunca del contenido del lote.

## Antes de activar sincronización de pedidos

Hace falta una segunda migración con el modelo autoritativo de pedidos/asignaciones y una operación transaccional (RPC/función de base de datos) que valide estado previo, versión, capacidad y disponibilidad; además debe aplicar la reasignación al rechazar sin cancelar el pedido del cliente. La recepción de eventos por sí sola no cumple ese requisito.
