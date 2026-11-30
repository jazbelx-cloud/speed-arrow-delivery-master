# SPEED ARROW — Plataforma logística urbana V1

**Estado:** decisión arquitectónica aprobada para orientar el desarrollo.  
**Alcance:** plataforma logística multiempresa y multicanal para Ciudad Obregón, Sonora.  
**Sistema maestro:** SPEED ARROW.  
**Primer canal de demanda integrado:** OfertZone.

## 1. Principio rector

SPEED ARROW es la plataforma y red logística central. Su objetivo es operar como proveedor logístico de referencia de Ciudad Obregón para comercios, restaurantes, marketplaces, empresas y clientes particulares. No es un módulo subordinado a OfertZone ni una flotilla exclusiva de un comercio.

OfertZone es un canal comercial y generador de demanda prioritario dentro del ecosistema. Sus pedidos de Market y Delivery se envían a SPEED ARROW para cotización, creación, despacho, asignación, seguimiento, incidencias y cierre. OfertZone no mantiene una operación de repartidores paralela para esos pedidos.

## 2. Dominios y responsabilidades

### SPEED ARROW — autoridad logística
- Red de repartidores, vehículos, cobertura, disponibilidad y capacidad.
- Comercios y puntos de recogida registrados como clientes/ubicaciones de la red.
- Cotizaciones y tarifas logísticas calculadas por servidor.
- Despacho, ofertas, asignación, reasignación, agrupación de pedidos y rutas.
- Estados logísticos, GPS/ubicación, navegación y seguimiento.
- Prueba de recogida/entrega, códigos, incidencias, cancelaciones y devoluciones.
- Ganancias de repartidores, liquidaciones, conciliación y auditoría.
- API, webhooks, integraciones, credenciales y aislamiento por cliente.

### OfertZone — canal comercial
- Catálogo, promociones, comercios afiliados, carrito, checkout y cobro del pedido.
- POS del comercio: recepción, aceptación, preparación, comandas, inventario, caja y ventas.
- Solicitud logística a SPEED ARROW cuando la modalidad del pedido requiera entrega.
- Presentación de tarifa/estado logístico y seguimiento al comprador.
- Conciliación comercial propia: venta, comisión de marketplace, pago al comercio y conceptos cobrados al cliente.
- No asigna repartidores ni altera estados logísticos autoritativos.

## 3. Arquitectura multi-tenant y canales

SPEED ARROW debe aceptar pedidos de distintos orígenes mediante adaptadores versionados, sin crear un motor de despacho por cada aplicación:

- `ofertzone_market`: pedidos de productos de Market, incluidos pedidos con múltiples comercios y varias recogidas.
- `ofertzone_delivery`: solicitudes de entrega generadas desde el vertical Delivery de OfertZone.
- `restaurant`: pedidos de restaurantes afiliados, desde OfertZone u otros canales.
- `business_direct`: solicitudes directas de comercios y empresas externas.
- `customer_direct`: entregas particulares entre origen y destino.
- Futuros canales: supermercado, farmacia permitida, paquetería local y otros verticales conforme a sus políticas.

Cada solicitud conserva `tenant_id`, `source_system`, `source_order_id`, `source_type`, `city_id`, `branch_id`, `idempotency_key` y referencia externa. La identidad del canal nunca sustituye la identidad logística del pedido.

## 4. Flujo canónico de una entrega

1. El canal comercial crea o actualiza el pedido y confirma que requiere entrega.
2. El adaptador servidor-a-servidor solicita cotización a SPEED ARROW.
3. El canal confirma el pedido y solicita la creación logística con una clave idempotente.
4. SPEED ARROW valida tenant, credencial, sucursal, cotización, cobertura, dirección, modalidad y reglas de servicio.
5. SPEED ARROW crea el trabajo logístico y sus paradas; aplica la política de despacho y ofrece el servicio a repartidores elegibles.
6. El comercio prepara el pedido en su POS. La preparación y la disponibilidad del paquete se comunican a SPEED ARROW como eventos comerciales/operativos, sin permitir que el POS asigne al repartidor.
7. SPEED ARROW controla aceptación, recogidas, ruta, entrega, incidencias, evidencia y cierre.
8. SPEED ARROW notifica cambios mediante webhooks firmados, reintentables e idempotentes; el canal actualiza sus pantallas y notifica al cliente.
9. Ambas plataformas concilian sus propios libros: SPEED ARROW la operación logística y pagos al repartidor; OfertZone la operación comercial y liquidación al vendedor.

## 5. Fuente de verdad y límites de escritura

| Dato | Sistema autoritativo |
|---|---|
| Catálogo, precio de producto, carrito y pago del comprador | OfertZone |
| Preparación y disponibilidad del pedido comercial | OfertZone / POS del comercio |
| Solicitud, cotización y referencia externa | SPEED ARROW para el registro logístico; OfertZone conserva su pedido comercial |
| Repartidor, oferta, asignación y reasignación | SPEED ARROW |
| Ubicación, ruta, paradas y ETA logística | SPEED ARROW |
| Estado de entrega, prueba, incidencias y cierre | SPEED ARROW |
| Comisión de marketplace y saldo del vendedor | OfertZone |
| Pago, ganancia y liquidación del repartidor | SPEED ARROW |

Los canales no deben escribir directamente tablas internas de despacho. Toda mutación logística pasa por API/RPC autenticada de SPEED ARROW.

## 6. Contrato mínimo de integración

### Solicitud de cotización
- Origen y destino geocodificados y validados.
- Ciudad, modalidad, fecha/hora requerida y tipo de vehículo/carga cuando aplique.
- Identificador de comercio/sucursal y canal.
- Importe y moneda únicamente cuando sean necesarios para reglas de seguro/cobro.

### Creación de entrega
- `source_system`, `source_order_id`, `source_type`, `tenant_id`, `branch_id`.
- `quote_id` vigente y `idempotency_key`.
- Contactos, instrucciones, paradas ordenadas y ventanas de servicio.
- Política de preparación, recogida, prueba de entrega y cancelación.

### Lectura y eventos
- Consulta de estado por ID externo/logístico y alcance de tenant.
- Webhooks firmados con timestamp, identificador único, reintentos y protección anti-replay.
- Eventos versionados: `delivery.created`, `delivery.offered`, `delivery.assigned`, `delivery.accepted`, `pickup.arrived`, `pickup.completed`, `delivery.in_transit`, `delivery.delivered`, `delivery.cancelled`, `delivery.incident`.
- Reconciliación periódica por API para recuperar eventos perdidos.

## 7. Seguridad y aislamiento

- Credenciales separadas por tenant, instalación y ambiente; permisos mínimos por scope.
- Secretos únicamente en servidor; nunca en PWA, POS, navegador ni almacenamiento local.
- Toda operación valida tenant, sucursal, propiedad del pedido e idempotencia.
- Webhooks con firma, timestamp, rotación de secreto y deduplicación.
- RLS y auditoría para datos personales, ubicación y financieros.
- Separación estricta entre pruebas y producción.

## 8. Migración desde el Delivery interno de OfertZone

El repositorio de OfertZone ya contiene tablas, triggers, API y paneles de delivery propios. Esos componentes son la implementación histórica y no deben seguir creando una segunda asignación de repartidores para los pedidos migrados a SPEED ARROW.

La migración debe ser gradual y por origen:
1. Inventariar triggers, RPC, rutas API y escritores de `delivery_jobs`, asignaciones, paradas, eventos y ledger.
2. Incorporar adaptador servidor-a-servidor de OfertZone a SPEED ARROW, con credencial protegida y registro idempotente.
3. Habilitar primero un comercio/vertical de prueba controlado, sin duplicar trabajos.
4. Verificar cotización, creación, preparación, despacho, estados, webhooks, cancelación, reintentos y conciliación.
5. Activar el origen completo y bloquear el escritor logístico local para ese origen, manteniendo lectura histórica.
6. Migrar los demás orígenes y retirar gradualmente pantallas/acciones de asignación local cuando ya no tengan responsabilidad.

**No borrar ni desactivar en bloque** tablas, triggers o paneles existentes. Antes se debe identificar cada consumidor y validar que SPEED ARROW cubra su responsabilidad.

## 9. Criterios de aceptación

- Un pedido no puede producir dos trabajos logísticos ni dos repartidores activos.
- Todos los repartidores y ofertas pertenecen al núcleo SPEED ARROW, no a un tenant comercial.
- Los pedidos Market multi-comercio conservan sus recogidas y destino como una sola operación logística cuando las reglas de agrupación lo permitan.
- Los estados comerciales y logísticos se sincronizan sin que un sistema sobrescriba al otro.
- La repetición de solicitudes y webhooks no duplica pedidos, asignaciones ni movimientos financieros.
- OfertZone puede consultar y mostrar el seguimiento sin acceder a tablas privadas de SPEED ARROW.
- SPEED ARROW puede incorporar otros clientes sin depender del código de OfertZone.

## 10. Orden de ejecución

1. Cerrar y probar API SPEED ARROW: cotización, creación idempotente, consulta de estado, cancelación y webhooks firmados/reintentables.
2. Completar el núcleo de despacho y operación multi-repartidor: oferta, aceptación/rechazo, expiración, reasignación, capacidad, rutas, incidencias y liquidaciones.
3. Construir el adaptador de OfertZone y su mapeo de pedidos Market/Delivery/restaurante.
4. Integrar POS de OfertZone con la preparación y disponibilidad del paquete, sin transferir control logístico.
5. Ejecutar pruebas end-to-end y activar progresivamente.
6. Abrir onboarding de comercios externos y clientes directos para convertir SPEED ARROW en red logística urbana.

## 11. Estado de implementación conocido

Este documento fija el modelo objetivo; no declara que todos los componentes estén implementados. El backend/API, la PWA de repartidor y los módulos históricos de OfertZone deben auditarse por separado. Cada entrega de trabajo debe indicar explícitamente: código guardado, migración aplicada, función desplegada, prueba ejecutada y comportamiento verificado.
