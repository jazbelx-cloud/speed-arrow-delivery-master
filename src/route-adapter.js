/**
 * Adaptador de rutas compatible con servicios OSRM Route API.
 * No usa un proveedor por defecto: el operador debe configurar explícitamente
 * baseUrl y proporcionar coordenadas verificadas.
 */
const ACTIVE = new Set(['assigned','picked_up','on_route']);
const validPoint = p => p && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lng)) &&
  Math.abs(Number(p.lat)) <= 90 && Math.abs(Number(p.lng)) <= 180;
const pointKey = p => `${Number(p.lng)},${Number(p.lat)}`;

function permutations(items) {
  if (!items.length) return [[]];
  const out=[];
  items.forEach((item,i)=>permutations(items.filter((_,j)=>j!==i)).forEach(rest=>out.push([item,...rest])));
  return out;
}
function validSequence(sequence) {
  const seen=new Set();
  for (const stop of sequence) {
    if (stop.kind==='pickup') seen.add(stop.orderId);
    if (stop.kind==='dropoff' && !seen.has(stop.orderId)) return false;
  }
  return true;
}
function makeStops(order) {
  const stops=[];
  if (!order.pickedUpAt && !['picked_up','on_route'].includes(order.status))
    stops.push({orderId:order.id,kind:'pickup',point:order.originCoordinates});
  stops.push({orderId:order.id,kind:'dropoff',point:order.destinationCoordinates});
  return stops;
}

export function createOsrmRouteProvider({baseUrl, fetchImpl=globalThis.fetch, profile='driving'}) {
  if (!baseUrl || typeof baseUrl!=='string') throw new Error('Configura baseUrl del proveedor de rutas.');
  if (typeof fetchImpl!=='function') throw new Error('No hay una implementación fetch disponible.');
  const root=baseUrl.replace(/\/$/,'');
  return {
    async route(points) {
      if (!Array.isArray(points)||points.length<2||points.some(p=>!validPoint(p)))
        throw new Error('La ruta requiere al menos dos coordenadas válidas.');
      const coords=points.map(pointKey).join(';');
      const url=`${root}/route/v1/${encodeURIComponent(profile)}/${coords}?overview=false&steps=false&alternatives=false`;
      const response=await fetchImpl(url,{headers:{Accept:'application/json'}});
      if (!response.ok) throw new Error(`Proveedor de rutas respondió HTTP ${response.status}.`);
      const body=await response.json();
      const route=body?.routes?.[0];
      if (body?.code!=='Ok'||!route||!Number.isFinite(route.distance)||!Number.isFinite(route.duration))
        throw new Error('El proveedor no devolvió métricas de ruta válidas.');
      return {distanceMeters:route.distance,durationSeconds:route.duration};
    }
  };
}

/**
 * Compara el recorrido actual (pedidos activos) con la mejor secuencia que
 * incorpora un pedido nuevo. Se limita a un máximo de dos pedidos activos.
 * vehicleCompatibility es una validación de carga/tipo que debe aportar el
 * dominio de flota; si no se proporciona, no se declara compatibilidad.
 */
export function createRouteGroupingEvaluator({routeProvider, vehicleCompatibility, maxExistingOrderDelaySeconds=300}) {
  if (!routeProvider || typeof routeProvider.route!=='function') throw new Error('Falta proveedor de rutas.');
  return async ({orders,rider,vehicle,existingOrders=[]}) => {
    if (!Array.isArray(orders)||orders.length!==2) return {feasible:false,reason:'Se requieren exactamente dos pedidos.'};
    const [first,second]=orders;
    if (!rider?.active || !vehicle) return {feasible:false,reason:'Repartidor o vehículo no operativo.'};
    if (existingOrders.length>=2) return {feasible:false,reason:'El repartidor ya alcanzó dos pedidos activos.'};
    if (typeof vehicleCompatibility!=='function') return {feasible:false,reason:'Falta la validación de carga y compatibilidad del vehículo.'};
    if (!vehicleCompatibility({orders:[first,second],vehicle})) return {feasible:false,reason:'La carga no es compatible con el vehículo.'};
    const start=rider.currentCoordinates;
    if (!validPoint(start)) return {feasible:false,reason:'Faltan coordenadas actuales verificadas del repartidor.'};
    const existing=existingOrders.filter(o=>ACTIVE.has(o.status));
    const baselineStops=existing.flatMap(makeStops);
    const candidateStops=[...makeStops(first),...makeStops(second)];
    if ([...baselineStops,...candidateStops].some(stop=>!validPoint(stop.point)))
      return {feasible:false,reason:'Faltan coordenadas verificadas de recogida o entrega.'};
    let baseline={distanceMeters:0,durationSeconds:0};
    if (baselineStops.length) {
      const basePlans=permutations(baselineStops).filter(validSequence);
      let bestBase=null;
      for (const sequence of basePlans) {
        const result=await routeProvider.route([start,...sequence.map(s=>s.point)]);
        if (!bestBase||result.durationSeconds<bestBase.durationSeconds) bestBase=result;
      }
      baseline=bestBase||baseline;
    }
    const allStops=[...baselineStops,...candidateStops];
    const feasibleSequences=permutations(allStops).filter(validSequence);
    if (!feasibleSequences.length) return {feasible:false,reason:'No existe una secuencia válida de recogidas y entregas.'};
    let best=null;
    for (const sequence of feasibleSequences) {
      const result=await routeProvider.route([start,...sequence.map(s=>s.point)]);
      if (!best||result.durationSeconds<best.route.durationSeconds) best={sequence,route:result};
    }
    const addedDistanceMeters=Math.max(0,best.route.distanceMeters-baseline.distanceMeters);
    const addedDurationSeconds=Math.max(0,best.route.durationSeconds-baseline.durationSeconds);
    // Estimación conservadora: el incremento total se toma como demora máxima
    // hasta que el proveedor entregue tiempos por tramo/ventanas más precisas.
    const estimatedExistingDelaySeconds=existing.length?addedDurationSeconds:0;
    const withinDelayLimit=estimatedExistingDelaySeconds<=maxExistingOrderDelaySeconds;
    return {
      feasible:withinDelayLimit,
      vehicleCompatible:true,
      sequenceValid:true,
      addedDistanceMeters,
      addedDurationSeconds,
      maxExistingOrderDelaySeconds:estimatedExistingDelaySeconds,
      sequence:best.sequence.map(s=>({orderId:s.orderId,stop:s.kind})),
      reason:withinDelayLimit?undefined:'La demora estimada supera el límite configurado.'
    };
  };
}

export {validPoint};
