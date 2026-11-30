# SPEED ARROW — Auditoría operativa del backend
Fecha de revisión: 2026-11-30
Proyecto Supabase: `vznwhugakgeqxruhjldn`
Repositorio: `jazbelx-cloud/speed-arrow-delivery-master`
Alcance: inspección de solo lectura. No se modificaron datos, funciones desplegadas ni configuración de producción.

## 1. Estado verificado

- `speed-arrow-api`: ACTIVE, versión 10, `verify_jwt=false`; autentica credenciales propias `sa_live_` mediante hash SHA-256 y valida estado, expiración y scopes.
- Rutas presentes: cotización, creación, lectura de entrega y checkout.
- No existe ruta API de cancelación aunque el modelo de scopes contempla `deliveries:cancel`.
- `dispatch-start`: ACTIVE, versión 4; requiere sesión de usuario y rol de despacho.
- `dispatch_next_delivery_offer`: admite ejecución de service role, pero consume candidatos previamente preparados en `delivery_assignment_candidate_queue`.
- `start_delivery_dispatch`: construye candidatos y lanza la primera oferta, pero exige personal de despacho autenticado.
- `release_due_scheduled_deliveries(50)`: job pg_cron activo cada minuto; procesa entregas programadas vencidas.
- Trigger `delivery_event_enqueue_integration_webhooks`: inserta eventos en el outbox para endpoints activos suscritos.
- Tablas de idempotencia y outbox tienen índices únicos y de recuperación por estado/fecha.

## 2. Riesgos y brechas confirmadas

### P0 — Despacho inmediato desde integraciones
`create_integration_delivery_order` crea la entrega en estado `pending` o `scheduled`, vincula el pedido externo y devuelve el registro. No construye candidatos ni llama al proceso de despacho inmediato. El job cron solo busca `status='scheduled'` con hora vencida. Por ello, una entrega inmediata creada por la API no queda automáticamente asignada por el flujo que se verificó.

**Corrección requerida:** crear una ruta interna de despacho de servicio, con validación estricta de service role, que comparta la lógica de elegibilidad de `start_delivery_dispatch`; ejecutarla dentro de una operación transaccional o mediante outbox de despacho. No otorgar al cliente externo permisos de despacho ni permitir elegir arbitrariamente al repartidor.

### P0 — Idempotencia con reserva separada
La API consulta `integration_idempotency`, inserta una reserva y después ejecuta el RPC de cotización/creación. Si el proceso termina inesperadamente entre la reserva y el guardado de la respuesta, los reintentos pueden quedar en `request_already_processing`. El borrado de reserva ante errores explícitos no cubre interrupciones abruptas.

**Corrección requerida:** trasladar reserva, operación de negocio y persistencia de respuesta a un RPC transaccional; alternativamente introducir lease con vencimiento, propietario de ejecución y recuperación segura. La clave debe permanecer ligada al hash de la solicitud y a la credencial.

### P1 — Cancelación externa
No existe endpoint `POST /v1/deliveries/{id}/cancel`. Antes de habilitarlo deben definirse estados cancelables, autorización por vínculo externo, reglas después de aceptar/recoger el pedido, cargos, efectos financieros, liberación del repartidor y evento de auditoría. La cancelación debe ser atómica y concurrente-segura.

### P1 — Webhooks
La generación transaccional de filas del outbox está implementada. No se verificó un despachador que reclame filas, firme solicitudes, aplique timeout, reintentos con backoff, registre intentos y envíe a dead-letter. No se registró ningún endpoint activo ni había filas en el outbox durante esta auditoría.

### P1 — Evidencia de ejecución
No había entregas ni filas de outbox en las consultas de estado realizadas. La infraestructura programada existe, pero no se observó evidencia de una entrega de prueba completa, desde creación hasta asignación y entrega confirmada.

## 3. Secuencia de implementación recomendada

1. Extraer la lógica de selección/elegibilidad a una función privada reutilizable; mantener las reglas actuales de aprobación, cumplimiento, vehículo, capacidad y límite de carga de trabajo.
2. Crear un flujo seguro de despacho para integraciones, con control de service role, bloqueo de orden, idempotencia y evento auditable.
3. Rediseñar idempotencia de cotización y creación con una sola transacción o lease recuperable.
4. Implementar cancelación con matriz de estados, concurrencia y efectos financieros definidos.
5. Implementar worker de webhooks: claim con `FOR UPDATE SKIP LOCKED`, firma HMAC, timestamp, timeout, reintentos exponenciales, límite de intentos, dead-letter y observabilidad.
6. Añadir pruebas automatizadas de concurrencia, reintentos, aislamiento entre credenciales/tenants, elegibilidad y fallos parciales.
7. Registrar OfertZone como primer consumidor después de superar las pruebas; migrar por vertical y mantener el histórico local en modo de solo lectura hasta validar conciliación.

## 4. Límites de esta auditoría

- No se hicieron escrituras SQL ni despliegues.
- No se ejecutó checkout ni se llamó a Stripe.
- No se emitieron, copiaron ni mostraron credenciales.
- No se crearon entregas ficticias en producción.
- Los documentos de arquitectura de integración ya existentes definen a SPEED ARROW como operador logístico central y a OfertZone como canal/cliente integrado; esta auditoría no altera esa relación.
