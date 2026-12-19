const OBREGON = [-109.9380, 27.4936];
let mapboxPromise, mapTokenPromise, riderMap = null, adminMap = null;
let riderMarkers = [], adminMarkers = [], riderLayers = [], adminLayers = [];
const geocodeCache = new Map();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function getToken() {
  if (!mapTokenPromise) {
    mapTokenPromise = (async () => {
      if (window.AndroidRider?.getMapToken) {
        const token = window.AndroidRider.getMapToken();
        if (typeof token !== 'string' || !token.startsWith('pk.')) throw new Error('Falta SPEED_ARROW_MAPBOX_TOKEN en la configuración de compilación Android.');
        return token;
      }
      const response = await fetch('/api/map-config', { method: 'GET', cache: 'no-store', credentials: 'same-origin' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || typeof body?.mapboxToken !== 'string' || !body.mapboxToken.startsWith('pk.')) throw new Error(body?.error || 'No se pudo obtener la configuración central de mapas.');
      return body.mapboxToken;
    })();
  }
  return mapTokenPromise;
}
async function loadMapbox() {
  const token = await getToken();
  if (window.mapboxgl) { window.mapboxgl.accessToken = token; return window.mapboxgl; }
  if (!mapboxPromise) mapboxPromise = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-sa-mapbox]')) {
      const css = document.createElement('link'); css.rel = 'stylesheet';
      css.href = 'https://api.mapbox.com/mapbox-gl-js/v3.9.4/mapbox-gl.css'; css.dataset.saMapbox = '1'; document.head.append(css);
    }
    const script = document.createElement('script');
    script.src = 'https://api.mapbox.com/mapbox-gl-js/v3.9.4/mapbox-gl.js';
    script.onload = () => { if (!window.mapboxgl) return reject(new Error('Mapbox GL JS no se pudo inicializar')); window.mapboxgl.accessToken = token; resolve(window.mapboxgl); };
    script.onerror = () => { mapboxPromise = null; reject(new Error('No se pudo cargar Mapbox. Revisa tu conexión.')); };
    document.head.append(script);
  });
  return mapboxPromise;
}
function ready(map) {
  if (map.isStyleLoaded()) return Promise.resolve();
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(fn,value)=>{if(settled)return;settled=true;clearTimeout(timer);map.off('load',onLoad);map.off('error',onError);fn(value);};
    const onLoad=()=>finish(resolve);
    const onError=(event)=>{if(!map.isStyleLoaded())finish(reject,new Error(event?.error?.message||'Mapbox no pudo cargar el mapa. Verifica token, permisos y conexión.'));};
    const timer=setTimeout(()=>finish(reject,new Error('Mapbox tardó demasiado en cargar. Revisa conexión y permisos del token.')),18000);
    map.once('load',onLoad);map.on('error',onError);
  });
}
function createMap(gl, el, current, zoom) {
  if (current) { current.resize(); return current; }
  return new gl.Map({ container: el, style: 'mapbox://styles/mapbox/light-v11', center: OBREGON, zoom, cooperativeGestures: true });
}
function addPin(gl, map, point, kind, label, html, list) {
  const node = document.createElement('div'); node.className = 'sa-map-pin ' + kind; node.innerHTML = kind.startsWith('rider') ? '<span class="sa-map-rider-dot"><i style="background:'+(kind==='rider-stale'?'#94a3b8':'#246bfc')+'"></i></span>' : '<span class="sa-map-stop">'+esc(label)+'</span>';
  const marker = new gl.Marker({element:node,anchor:'bottom'}).setLngLat(point)
    .setPopup(new gl.Popup({offset:22,maxWidth:'280px'}).setHTML(html)).addTo(map);
  list.push(marker);
}
function clearPins(list) { list.forEach(x => x.remove()); list.length = 0; }
function clearLines(map, list) {
  if (map && map.isStyleLoaded()) list.forEach(id => { if (map.getLayer(id+'-line')) map.removeLayer(id+'-line'); if (map.getLayer(id+'-casing')) map.removeLayer(id+'-casing'); if (map.getSource(id)) map.removeSource(id); });
  list.length = 0;
}
function addressPoint(address) {
  if(!address||typeof address!=='object')return null;
  const lat=Number(address.latitude??address.lat??address.coordinates?.[1]);
  const lng=Number(address.longitude??address.lng??address.lon??address.coordinates?.[0]);
  return Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180?[lng,lat]:null;
}
async function geocode(address) {
  if (!address) return null;
  const key = typeof address === 'string' ? address : JSON.stringify(address);
  if (geocodeCache.has(key)) return geocodeCache.get(key);
  const query = typeof address === 'string' ? address : [address.formatted_address,address.formatted,address.label,address.address_line,address.address,address.street,address.reference,address.city,address.state,address.country,'Ciudad Obregón, Sonora, México'].filter(Boolean).join(', ');
  try {
    const url = 'https://api.mapbox.com/geocoding/v5/mapbox.places/'+encodeURIComponent(query)+'.json?country=mx&limit=1&proximity='+OBREGON.join(',')+'&access_token='+encodeURIComponent(await getToken());
    const res = await fetch(url); if (!res.ok) throw new Error('Geocodificación no disponible');
    const data = await res.json(), point = data.features?.[0]?.center || null; geocodeCache.set(key,point); return point;
  } catch { geocodeCache.set(key,null); return null; }
}
async function route(points) {
  const coords = points.map(p => p.join(',')).join(';');
  const url = 'https://api.mapbox.com/directions/v5/mapbox/driving/'+coords+'?geometries=geojson&overview=full&steps=false&access_token='+encodeURIComponent(await getToken());
  const res = await fetch(url); if (!res.ok) throw new Error('No se pudo calcular la ruta Mapbox');
  const data = await res.json(); return data.code === 'Ok' ? data.routes?.[0] || null : null;
}
async function drawLine(map, points, id, list, color) {
  if (points.length < 2) return null;
  const result = await route(points); if (!result) return null; await ready(map);
  if (map.getLayer(id+'-line')) map.removeLayer(id+'-line'); if (map.getLayer(id+'-casing')) map.removeLayer(id+'-casing'); if (map.getSource(id)) map.removeSource(id);
  map.addSource(id,{type:'geojson',data:{type:'Feature',properties:{},geometry:result.geometry}});
  map.addLayer({id:id+'-casing',type:'line',source:id,layout:{'line-join':'round','line-cap':'round'},paint:{'line-color':'#ffffff','line-width':12,'line-opacity':.96}});
  map.addLayer({id:id+'-line',type:'line',source:id,layout:{'line-join':'round','line-cap':'round'},paint:{'line-color':'#246BFD','line-width':7,'line-opacity':1}});
  if (!list.includes(id)) list.push(id); return result;
}
function fit(map, points, zoom) {
  if (!points.length) return map.setCenter(OBREGON),map.setZoom(zoom);
  if (points.length===1) return map.flyTo({center:points[0],zoom:15});
  const bounds = new window.mapboxgl.LngLatBounds(points[0],points[0]); points.slice(1).forEach(p=>bounds.extend(p));
  map.fitBounds(bounds,{padding:55,maxZoom:15,duration:450});
}
function addressText(v) { if(!v)return 'Dirección por confirmar'; if(typeof v==='string')return v; return [v.formatted,v.address_line,v.address,v.street,v.reference,v.city].filter(Boolean).join(', ')||'Dirección por confirmar'; }

export async function mountRiderMap({elementId='saRiderMap',position=null,offers=[],activeOrders=[]}={}) {
  const el=document.getElementById(elementId); if(!el)return;
  const meta=document.getElementById('saRiderRouteMeta');
  try {
    const gl=await loadMapbox(); if(!document.getElementById(elementId))return;
    if(riderMap && riderMap.getContainer()!==el){riderMap.remove();riderMap=null;clearPins(riderMarkers);riderLayers.length=0;}
    riderMap=createMap(gl,el,riderMap,13); await ready(riderMap);
    clearPins(riderMarkers); clearLines(riderMap,riderLayers);
    const points=[];
    if(position && Number.isFinite(Number(position.lng)) && Number.isFinite(Number(position.lat))) {
      const p=[Number(position.lng),Number(position.lat)]; points.push(p);
      addPin(gl,riderMap,p,'rider','TÚ','<b>Tu ubicación actual</b>',riderMarkers);
    }
    const active=activeOrders[0]||null;
    const order=active||offers[0]?.order;
    if(order) {
      const pickup=addressPoint(order.pickup_address)||await geocode(order.pickup_address),drop=addressPoint(order.delivery_address)||await geocode(order.delivery_address);
      if(pickup){points.push(pickup);addPin(gl,riderMap,pickup,'pickup','R','<b>Recoger pedido</b><br>'+esc(addressText(order.pickup_address)),riderMarkers);}
      if(drop){points.push(drop);addPin(gl,riderMap,drop,'drop','E','<b>Entregar pedido</b><br>'+esc(addressText(order.delivery_address)),riderMarkers);}
      const status=String(order.status||'pending');
      const goingToDropoff=active&&['picked_up','in_transit','at_delivery'].includes(status);
      const target=goingToDropoff?drop:pickup;
      const routePoints=[position?[Number(position.lng),Number(position.lat)]:null,target||(pickup&&drop?pickup:null)].filter(Boolean);
      if(!position&&pickup&&drop)routePoints.splice(0,routePoints.length,pickup,drop);
      if(routePoints.length>=2) {
        try { const r=await drawLine(riderMap,routePoints,'sa-rider-route',riderLayers,'#246BFD'); if(meta)meta.textContent=r?(active?(goingToDropoff?'Ruta actual hacia el cliente':'Ruta actual hacia el comercio'):'Ruta de la solicitud')+' · '+(r.distance/1000).toFixed(2)+' km · '+Math.max(1,Math.round(r.duration/60))+' min':'No se pudo calcular la ruta.'; const d=document.getElementById('saRouteDistance'),t=document.getElementById('saRouteDuration'); if(d)d.textContent=r?(r.distance/1000).toFixed(2)+' km':'— km'; if(t)t.textContent=r?Math.max(1,Math.round(r.duration/60))+' min':'— min'; }
        catch(e){if(meta)meta.textContent=e.message;}
      } else if(meta) meta.textContent='No hay suficientes ubicaciones verificables para trazar la ruta.';
    } else if(meta) meta.textContent=position?'Tu ubicación está visible. Cuando recibas una oferta o una entrega asignada aparecerán el negocio, el cliente y la ruta.':'Activa tu ubicación para mostrar tu posición y la ruta de la entrega.';
    fit(riderMap,points,13); setTimeout(()=>riderMap?.resize(),120);
  } catch(e) {
    if(riderMap){riderMap.remove();riderMap=null;}
    el.innerHTML='<div class="sa-map-fallback" role="status"><strong>Mapa no disponible</strong><br>'+esc(e.message||'No se pudo inicializar Mapbox.')+'</div>';
    if(meta)meta.textContent='No se pudo cargar el mapa.';
  }
}
export async function mountAdminMap({elementId='saAdminMap',locations=[],orders=[]}={}) {
  const el=document.getElementById(elementId); if(!el)return;
  try {
    const gl=await loadMapbox(); if(!document.getElementById(elementId))return;
    if(adminMap && adminMap.getContainer()!==el){adminMap.remove();adminMap=null;clearPins(adminMarkers);adminLayers.length=0;}
    adminMap=createMap(gl,el,adminMap,12); await ready(adminMap);
    clearPins(adminMarkers); clearLines(adminMap,adminLayers);
    const points=[];
    for(const loc of locations) {
      const lat=Number(loc.latitude??loc.lat??loc.position?.latitude),lng=Number(loc.longitude??loc.lng??loc.position?.longitude); if(!Number.isFinite(lat)||!Number.isFinite(lng))continue;
      const p=[lng,lat];points.push(p);
      addPin(gl,adminMap,p,loc.is_recent===false?'rider-stale':'rider','SA','<b>'+esc(loc.rider_name||'Repartidor')+'</b><br>Estado: '+(loc.is_recent===false?'Última ubicación · sin señal reciente':'En vivo')+'<br>Actualizado: '+esc(loc.updated_at?new Date(loc.updated_at).toLocaleTimeString('es-MX'):'—')+'<br>Precisión GPS: ±'+Math.round(Number(loc.accuracy_meters)||0)+' m',adminMarkers);
    }
    const active=orders.filter(o=>!['delivered','completed','cancelled'].includes(o.status)).slice(0,8);
    for(let i=0;i<active.length;i++) {
      const order=active[i],pickup=addressPoint(order.pickup_address)||await geocode(order.pickup_address),drop=addressPoint(order.delivery_address)||await geocode(order.delivery_address);
      const label=String(order.order_code||order.id||'Pedido').slice(0,32),routePoints=[];
      if(pickup){points.push(pickup);routePoints.push(pickup);addPin(gl,adminMap,pickup,'pickup','R','<b>Recoger · '+esc(label)+'</b><br>'+esc(addressText(order.pickup_address)),adminMarkers);}
      if(drop){points.push(drop);routePoints.push(drop);addPin(gl,adminMap,drop,'drop','E','<b>Entregar · '+esc(label)+'</b><br>'+esc(addressText(order.delivery_address)),adminMarkers);}
      if(routePoints.length>=2)try{await drawLine(adminMap,routePoints,'sa-admin-route-'+i,adminLayers,'#16a36a');}catch(e){console.warn('Ruta administrativa Mapbox:',e);}
    }
    fit(adminMap,points,12);
    const count=document.getElementById('saAdminMapCount');if(count){const recent=locations.filter(x=>x.is_recent!==false).length,stale=locations.length-recent;count.textContent=recent+' repartidor(es) en vivo'+(stale?' · '+stale+' última(s) ubicación(es) sin señal':'')+' · '+active.length+' pedidos activos';}
    requestAnimationFrame(()=>adminMap?.resize());setTimeout(()=>adminMap?.resize(),350);setTimeout(()=>adminMap?.resize(),900);
  } catch(e) {
    if(adminMap){adminMap.remove();adminMap=null;}
    el.innerHTML='<div class="sa-map-fallback" role="status"><strong>Mapa no disponible</strong><br>'+esc(e.message||'No se pudo inicializar Mapbox.')+'</div>';
    const count=document.getElementById('saAdminMapCount');if(count)count.textContent='No se pudo cargar el mapa';
  }
}
