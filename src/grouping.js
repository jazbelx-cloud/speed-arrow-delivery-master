/**
 * Propuestas seguras de agrupación. No calcula rutas por sí mismo:
 * exige un evaluador externo con métricas de ruta verificables.
 * El evaluador debe devolver { feasible, addedDistanceMeters, addedDurationSeconds,
 * maxExistingOrderDelaySeconds, vehicleCompatible, sequenceValid }.
 */
const ACTIVE = new Set(['assigned','picked_up','on_route']);
const validPoint = p => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) &&
  Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;

export async function evaluateGroupingCandidate({db, firstOrder, secondOrder, rider, routeEvaluator, limits={}}){
  const maxDetour=Number.isFinite(limits.maxAddedDistanceMeters)?limits.maxAddedDistanceMeters:1500;
  const maxDelay=Number.isFinite(limits.maxExistingOrderDelaySeconds)?limits.maxExistingOrderDelaySeconds:300;
  const reject=(reason)=>({accepted:false,reason,orderIds:[firstOrder?.id,secondOrder?.id].filter(Boolean)});
  if(!db||!firstOrder||!secondOrder||!rider)return reject('Faltan datos del pedido o repartidor.');
  if(firstOrder.id===secondOrder.id)return reject('No se puede agrupar un pedido consigo mismo.');
  if(firstOrder.status!=='ready'||firstOrder.riderId||secondOrder.status!=='ready'||secondOrder.riderId)
    return reject('Ambos pedidos deben estar listos y sin asignar.');
  if(!rider.active||!['available','busy'].includes(rider.status))return reject('El repartidor no está activo y disponible.');
  const active=db.orders.filter(o=>o.riderId===rider.id&&ACTIVE.has(o.status));
  if(active.length>=2)return reject('El repartidor ya alcanzó el máximo de dos pedidos activos.');
  const vehicle=db.vehicles.find(v=>v.id===rider.vehicleId);
  if(!vehicle||!['available','busy'].includes(vehicle.status))return reject('No hay vehículo operativo asignado.');
  if(!validPoint(firstOrder.destinationCoordinates)||!validPoint(secondOrder.destinationCoordinates))
    return reject('Faltan coordenadas verificadas de uno o ambos destinos.');
  if(typeof routeEvaluator!=='function')return reject('No hay proveedor/evaluador de rutas conectado.');
  let metrics;
  try { metrics=await routeEvaluator({orders:[firstOrder,secondOrder],rider,vehicle,existingOrders:active}); }
  catch { return reject('El evaluador de rutas no pudo calcular una propuesta.'); }
  if(!metrics||metrics.feasible!==true)return reject(metrics?.reason||'La secuencia no es viable según el evaluador de rutas.');
  if(metrics.vehicleCompatible!==true)return reject('La carga no es compatible con el vehículo.');
  if(metrics.sequenceValid!==true)return reject('La secuencia de recogida y entrega no es válida.');
  if(!Number.isFinite(metrics.addedDistanceMeters)||!Number.isFinite(metrics.addedDurationSeconds)||!Number.isFinite(metrics.maxExistingOrderDelaySeconds))
    return reject('El evaluador no entregó métricas completas y verificables.');
  if(metrics.addedDistanceMeters<0||metrics.addedDurationSeconds<0||metrics.maxExistingOrderDelaySeconds<0)
    return reject('El evaluador entregó métricas inválidas.');
  if(metrics.addedDistanceMeters>maxDetour)return reject('La desviación de distancia supera el límite configurado.');
  if(metrics.maxExistingOrderDelaySeconds>maxDelay)return reject('La demora de pedidos existentes supera el límite configurado.');
  return {accepted:true,orderIds:[firstOrder.id,secondOrder.id],riderId:rider.id,riderName:rider.name,vehicleId:vehicle.id,
    metrics:{addedDistanceMeters:metrics.addedDistanceMeters,addedDurationSeconds:metrics.addedDurationSeconds,maxExistingOrderDelaySeconds:metrics.maxExistingOrderDelaySeconds},
    requiresOperatorApproval:true,autonomousAssignment:false};
}
