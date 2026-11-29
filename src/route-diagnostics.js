/**
 * Diagnóstico de conectividad del proveedor: calcula una ruta de prueba
 * repartidor -> comercio -> destino. No asigna pedidos ni valida agrupaciones.
 */
import {createOsrmRouteProvider, validPoint} from './route-adapter.js';

export async function runRouteDiagnostic({config, rider, merchant, order, fetchImpl=globalThis.fetch}) {
  if (!config?.baseUrl) throw new Error('Configura primero el proveedor de rutas.');
  const start=rider?.currentCoordinates;
  const pickup=merchant?.originCoordinates;
  const dropoff=order?.destinationCoordinates;
  if (![start,pickup,dropoff].every(validPoint))
    throw new Error('Faltan coordenadas verificadas del repartidor, comercio o destino.');
  const provider=createOsrmRouteProvider({baseUrl:config.baseUrl,profile:config.profile||'driving',fetchImpl});
  const result=await provider.route([start,pickup,dropoff]);
  return {...result,stopCount:3,orderId:order.id,riderId:rider.id,profile:config.profile||'driving'};
}
