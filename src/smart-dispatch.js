import {activeOrdersForRider,availableRiders} from './domain.js';

/**
 * Nivel 1 del motor de despacho: analiza y recomienda, no asigna automáticamente.
 * La versión local no dispone de coordenadas, ETA ni geometría de rutas; por eso
 * nunca declara que dos destinos son compatibles ni calcula proximidad.
 */
export function recommendDispatch(db){
  const pending=db.orders.filter(o=>o.status==='ready'&&!o.riderId);
  const recommendations=pending.map(order=>{
    const candidates=availableRiders(db)
      .map(r=>({
        riderId:r.id,
        riderName:r.name,
        activeLoad:activeOrdersForRider(db,r.id).length,
        vehicleId:r.vehicleId||null,
        vehicleType:db.vehicles.find(v=>v.id===r.vehicleId)?.type||'Sin vehículo',
        vehicleCapacity:db.vehicles.find(v=>v.id===r.vehicleId)?.capacity||'No especificada'
      }))
      .sort((a,b)=>a.activeLoad-b.activeLoad||a.riderId.localeCompare(b.riderId));
    return {
      orderId:order.id,
      merchantId:order.merchantId,
      destination:order.destination,
      recommendation:candidates[0]||null,
      alternatives:candidates.slice(1),
      evaluatedAt:new Date().toISOString(),
      basis:candidates.length
        ? 'Menor carga activa; vehículo operativo; perfil activo; límite de dos pedidos.'
        : 'No hay repartidores elegibles con la información disponible.'
    };
  });
  return {
    level:1,
    recommendations,
    limitations:[
      'Sin GPS ni coordenadas no se puede evaluar cercanía.',
      'Sin tiempos estimados no se puede validar ETA ni promesas de entrega.',
      'No se agrupan pedidos automáticamente: falta validar distancia, secuencia y compatibilidad de destinos.'
    ]
  };
}
