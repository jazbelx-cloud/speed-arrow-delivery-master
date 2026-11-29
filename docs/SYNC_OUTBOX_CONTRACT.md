# Contrato de eventos para sincronización · v1

## Estado actual

La aplicación registra eventos operativos en `syncOutbox` dentro del almacenamiento local. La bandeja es durable en el navegador y viaja en el respaldo JSON. La vista **Sincronización** permite revisar y exportar el lote pendiente. Esta versión NO realiza solicitudes de red, NO autentica usuarios y NO marca eventos como confirmados por sí sola.

## Esquema de lote

```json
{
  "schema": "jazbelx.delivery.sync-batch.v1",
  "exportedAt": "ISO-8601",
  "events": [
    {
      "eventId": "string único e idempotente",
      "type": "order.assigned | rider.assignment.accepted | rider.assignment.rejected | order.status.changed",
      "aggregateId": "ID del pedido",
      "actorType": "operator | rider | system",
      "actorId": "ID o null",
      "occurredAt": "ISO-8601",
      "payload": {}
    }
  ]
}
```

## Requisitos obligatorios del backend

1. Aceptar lotes por HTTPS con autenticación y autorización por rol/identidad.
2. Aplicar idempotencia por `eventId`; reintentar un mismo lote no debe duplicar acciones.
3. Validar que `actorId` corresponde al usuario autenticado. Nunca confiar en el actor declarado por el cliente.
4. Validar transición de estado y asignación dentro de una transacción; el cliente no es autoridad para asignar.
5. Resolver conflictos por versión/`updatedAt` del agregado y devolver conflicto explícito, no sobrescribir silenciosamente.
6. Confirmar únicamente los `eventId` aceptados, y devolver errores por evento.
7. Registrar auditoría de actor real, timestamp de servidor, resultado y motivo.
8. Rechazar eventos fuera de orden cuando la versión previa no coincida.

## Respuesta recomendada

```json
{
  "accepted": ["event-id"],
  "rejected": [{"eventId":"event-id","code":"CONFLICT","message":"..."}]
}
```

## Seguridad y límites

- No guardar tokens ni secretos en `localStorage`.
- No considerar el export JSON como transporte seguro ni como respaldo cifrado.
- Los rechazos no cancelan el pedido del cliente: el backend debe liberar la asignación y ejecutar la búsqueda de otro repartidor como una operación transaccional independiente.
- GPS, push y sincronización multi-dispositivo quedan fuera de esta versión.
