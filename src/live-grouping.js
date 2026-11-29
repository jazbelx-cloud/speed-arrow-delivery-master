/**
 * Orquestador de evaluación de agrupaciones con rutas reales.
 * Solo devuelve una propuesta; nunca modifica pedidos ni asigna repartidores.
 * La compatibilidad exige carga explícita en pedidos y capacidad numérica del vehículo.
 */
import {createOsrmRouteProvider, createRouteGroupingEvaluator} from './route-adapter.js';
import {evaluateGroupingCandidate} from './grouping.js';

export async function evaluateLiveGrouping({db, firstOrder, secondOrder, rider, config, fetchImpl=globalThis.fetch}) {
  if (!config?.baseUrl) return {accepted:false, reason:'Configura primero el proveedor de rutas.'};
  const vehicle = db?.vehicles?.find(v => v.id === rider?.vehicleId);
  const loads = [firstOrder?.loadUnits, secondOrder?.loadUnits];
  const capacity = Number(vehicle?.maxLoadUnits);
  if (!loads.every(n => Number.isFinite(Number(n)) && Number(n) > 0))
    return {accepted:false, reason:'Registra unidades de carga para ambos pedidos antes de evaluar compatibilidad.'};
  if (!Number.isFinite(capacity) || capacity <= 0)
    return {accepted:false, reason:'Registra la capacidad numérica del vehículo antes de evaluar compatibilidad.'};
  const routeProvider = createOsrmRouteProvider({baseUrl:config.baseUrl, profile:config.profile || 'driving', fetchImpl});
  const routeEvaluator = createRouteGroupingEvaluator({
    routeProvider,
    maxExistingOrderDelaySeconds:Number(config.maxExistingOrderDelaySeconds ?? 300),
    vehicleCompatibility:({orders, vehicle:assignedVehicle}) =>
      Number(orders[0].loadUnits) + Number(orders[1].loadUnits) <= Number(assignedVehicle.maxLoadUnits)
  });
  return evaluateGroupingCandidate({
    db, firstOrder, secondOrder, rider, routeEvaluator,
    limits:{maxExistingOrderDelaySeconds:Number(config.maxExistingOrderDelaySeconds ?? 300),
      maxAddedDistanceMeters:Number(config.maxAddedDistanceMeters ?? 1500)}
  });
}
