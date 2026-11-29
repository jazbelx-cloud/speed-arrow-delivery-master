# Contrato del proveedor de rutas

## Adaptador incluido
`createOsrmRouteProvider({ baseUrl, fetchImpl?, profile? })` devuelve `{ route(points) }`.

- `baseUrl`: endpoint base configurado por el operador, compatible con OSRM Route API.
- `profile`: perfil de movilidad admitido por el proveedor (por defecto `driving`).
- `points`: mínimo dos objetos `{ lat, lng }` con coordenadas verificadas.
- Respuesta normalizada: `{ distanceMeters, durationSeconds }`.

## Evaluador de agrupación
`createRouteGroupingEvaluator({ routeProvider, vehicleCompatibility, maxExistingOrderDelaySeconds? })` devuelve una función asíncrona compatible con el contrato de `evaluateGroupingCandidate`.

El evaluador:
1. Exige exactamente dos pedidos candidatos.
2. Exige repartidor activo, vehículo y posición actual.
3. Rechaza si ya hay dos pedidos activos.
4. Exige validación explícita de carga/vehículo.
5. Genera secuencias respetando recogida antes de entrega.
6. Compara ruta base y secuencias con el pedido añadido.
7. Devuelve métricas o rechazo explícito.

## Limitaciones conocidas
- El adaptador no obtiene GPS ni geocodifica direcciones.
- No se ha configurado ni probado un proveedor externo real; las pruebas usan `fetch` simulado.
- La estimación de demora es conservadora y no sustituye ETA por parada ni ventanas de entrega.
- No hay reserva transaccional, concurrencia multiusuario ni asignación autónoma.
- No activar Nivel 2+ en producción hasta validar proveedor, tiempos comprometidos, capacidad física y controles de concurrencia en backend.

## Configuración desde la interfaz (DELIVERY MASTER 0.2)
El Centro de despacho incluye un formulario para guardar `meta.routeProvider`:
`baseUrl`, `profile`, `maxExistingOrderDelaySeconds` y `configuredAt`.
La interfaz valida formato URL, protocolo HTTP(S), ausencia de credenciales embebidas
y límite de demora no negativo. La configuración se guarda en el almacenamiento local
y queda registrada en Actividad.

**Importante:** guardar la configuración no ejecuta una solicitud al proveedor ni
habilita por sí solo la evaluación de agrupaciones. La integración de ejecución requiere
conectar los datos persistidos al evaluador, validar carga/capacidad con reglas de dominio
y ejecutar pruebas de red y de concurrencia antes de cualquier uso operativo.
