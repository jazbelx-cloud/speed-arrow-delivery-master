# API de ofertas remotas — DELIVERY MASTER 0.2

Este contrato habilita las llamadas autenticadas desde un cliente Supabase ya conectado. No activa por sí mismo el entorno remoto.

## Secuencia del operador

1. Confirmar que el pedido exista en `delivery_orders`, esté `ready` y no tenga repartidor asignado.
2. Enviar `queueCandidates({ orderId, candidates })` a `delivery-offer-queue`. Cada candidato debe incluir `routeVerified: true`, `vehicleVerified: true` y evidencia: `distanceMeters`, `durationSeconds`, `vehicleCapacityUnits`, `orderLoadUnits`, `vehicleId`, `routeProvider`.
3. Enviar `createOffer({ offerId: crypto.randomUUID(), orderId, riderId, ttlSeconds: 45 })` para el primer candidato.
4. El endpoint marca ese candidato como `offered`; los restantes quedan `queued` para avance por rechazo/vencimiento.

## Respuesta del repartidor

`respondToOffer({ offerId, response: 'accept' | 'reject', reason })` invoca la misma Edge Function. La función verifica JWT, membership y propiedad de la oferta. Un rechazo no cancela el pedido; inicia el avance a la siguiente alternativa revisada.

## Seguridad y límites

- El navegador solo usa URL, anon/publishable key y access token del usuario.
- `SUPABASE_SERVICE_ROLE_KEY` permanece exclusivamente en Edge Functions.
- Los IDs de oferta son UUID; los IDs de pedido/repartidor deben coincidir con los registros remotos.
- Las rutas y capacidades son evidencia proporcionada/revisada por operador, no cálculos automáticos del cliente.
- No se ejecutaron migraciones ni llamadas a un proyecto Supabase real durante esta entrega.

## Publicación desde DELIVERY MASTER

El Centro de despacho ahora muestra **Enviar secuencia a Supabase** cuando existe una sesión de operador verificada en memoria. Antes de publicar, el operador debe mapear explícitamente el ID del pedido local y cada ID de repartidor al identificador correspondiente en Supabase. El cliente vuelve a verificar `/auth/v1/user`, registra la cola revisada y crea la primera oferta con UUID y TTL de 45 segundos.

La publicación remota no cambia el pedido local ni pretende sincronizar automáticamente ambos modelos. El resultado remoto (ID de oferta, ID remoto del pedido, usuario operador y fecha) queda anotado en el plan local. Si la cola se inserta y la creación de la oferta falla, puede quedar una cola remota sin oferta inicial: revisar `delivery_assignment_candidate_queue` antes de reintentar para evitar duplicados. No se deben reutilizar IDs locales `SA-*` o `RD-*` salvo que coincidan con los IDs reales de las tablas remotas.

La respuesta remota del repartidor requiere una sesión JWT de un miembro con rol `rider` y `rider_id` correspondiente. La sesión de operador no puede aceptar/rechazar ofertas en nombre del repartidor. La bandeja local continúa siendo demostrativa hasta construir y probar una vista autenticada de repartidor.


## Bandeja remota del repartidor

La Edge Function `delivery-assignment-offer` acepta `action: "inbox"` sin `offerId`, exclusivamente para memberships activas con rol `rider` y `rider_id`. La consulta se ejecuta con `service_role` dentro de la función y devuelve solo ofertas pendientes no vencidas cuyo pedido siga `assigned` al mismo repartidor. La respuesta incluye `offer_id`, `order_id`, `rider_id`, `created_at`, `expires_at` y un resumen mínimo del pedido.

El cliente llama a `listMyPendingOffers()` y presenta acciones remotas de aceptar/rechazar. Cada respuesta vuelve a verificarse en servidor mediante `delivery_respond_assignment_offer`; la UI no cambia el pedido local ni considera completada una respuesta hasta recibir confirmación HTTP satisfactoria. La identidad de repartidor procede de `delivery_memberships`, nunca del selector local.
