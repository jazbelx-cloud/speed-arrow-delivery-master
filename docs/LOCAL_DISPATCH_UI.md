# Panel local de secuencias de despacho

## Flujo
1. En Centro de despacho, elegir un pedido `Listo` y sin repartidor.
2. Preparar una secuencia de hasta tres repartidores elegibles, sin duplicados.
3. Confirmar revisión de ruta y compatibilidad de vehículo/capacidad. Sin ambas confirmaciones, el formulario bloquea la creación.
4. Capturar proveedor o método, distancia, duración y una referencia de evidencia.
5. El primer candidato recibe una oferta local con TTL de demostración de 45 segundos; los siguientes quedan en cola.
6. Aceptar desde la bandeja del repartidor cierra la secuencia. Rechazar avanza inmediatamente al siguiente candidato elegible. Si no quedan candidatos, el pedido regresa a `Listo`, nunca se cancela por el rechazo.
7. El operador puede simular el vencimiento de una oferta después de 45 segundos.

## Datos y límites
- Persistencia local: `dispatchPlans` dentro del almacén del navegador y del respaldo JSON.
- La evidencia y verificaciones son capturas/atestaciones del operador, no verificaciones automáticas de un proveedor externo.
- No hay GPS en vivo, cálculo de rutas, ETA, push real ni comunicación entre dispositivos en este panel.
- No se ejecutan migraciones ni se realizan llamadas a Supabase desde esta UI.

## Adaptador autenticado Supabase (iteración de integración)
- La sección Datos y respaldo permite guardar únicamente la URL del proyecto y la clave `anon`/publishable.
- La pantalla de sincronización solicita un access token de una sesión ya autenticada. El token vive solo en memoria y se pierde al recargar o cerrar la página.
- El adaptador verifica el JWT con `/auth/v1/user` y transmite lotes al endpoint `delivery-sync-ingest`.
- Solo se marcan como confirmados los `eventId` incluidos por el servidor en `accepted` o `duplicates`. Los rechazados permanecen como fallidos con el código de respuesta.
- La Edge Function valida la membership y el rol. Un usuario operador/admin puede enviar eventos operativos; un usuario repartidor solo puede enviar sus eventos propios.
- El endpoint actual persiste eventos idempotentes; no actualiza el estado autoritativo de pedidos ni crea ofertas. Esta integración no debe confundirse con despacho remoto completo.
- No se almacena `access_token`, contraseña, `service_role`, secreto VAPID ni secreto del worker en el navegador.
