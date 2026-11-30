const OBREGON=[27.4936,-109.9380];
let leafletPromise,riderMap=null,adminMap=null;const geocodeCache=new Map();
function leaflet(){
 if(window.L)return Promise.resolve(window.L);
 if(!leafletPromise)leafletPromise=new Promise((resolve,reject)=>{
  if(!document.querySelector('link[data-sa-leaflet]')){const l=document.createElement('link');l.rel='stylesheet';l.href='https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';l.dataset.saLeaflet='1';document.head.append(l)}
  const s=document.createElement('script');s.src='https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';s.onload=()=>resolve(window.L);s.onerror=()=>reject(new Error('No se pudo cargar el mapa'));document.head.append(s)
 });
 return leafletPromise;
}
async function geocode(address){
 if(!address)return null;
 const cacheKey=typeof address==='string'?address:JSON.stringify(address);if(geocodeCache.has(cacheKey))return geocodeCache.get(cacheKey);
 const q=typeof address==='string'?address:[address.address,address.street,address.reference,address.city,'Ciudad Obregón, Sonora, México'].filter(Boolean).join(', ');
 try{const r=await fetch('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q='+encodeURIComponent(q));const a=await r.json();const point=a?.[0]?{lat:Number(a[0].lat),lng:Number(a[0].lon)}:null;geocodeCache.set(cacheKey,point);return point}catch{return null}
}
function markerIcon(L,color,label){
 return L.divIcon({className:'sa-map-pin-wrap',html:'<div class="sa-map-pin '+color+'">'+label+'</div>',iconSize:[34,42],iconAnchor:[17,38]});
}
export async function mountRiderMap({elementId='saRiderMap',position=null,offers=[]}={}){
 const el=document.getElementById(elementId);if(!el)return;
 try{
  const L=await leaflet();if(!document.getElementById(elementId))return;
  if(riderMap){riderMap.remove();riderMap=null}
  const map=L.map(el,{zoomControl:true}).setView(position?[position.lat,position.lng]:OBREGON,position?15:13);riderMap=map;
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap'}).addTo(map);
  const points=[];
  if(position){L.marker([position.lat,position.lng],{icon:markerIcon(L,'rider','TÚ')}).addTo(map).bindPopup('Tu ubicación actual');points.push([position.lat,position.lng])}
  const offer=offers[0],order=offer?.order;
  if(order){
   const pickup=await geocode(order.pickup_address),drop=await geocode(order.delivery_address);
   if(pickup){L.marker([pickup.lat,pickup.lng],{icon:markerIcon(L,'pickup','R')}).addTo(map).bindPopup('Punto de recolección');points.push([pickup.lat,pickup.lng])}
   if(drop){L.marker([drop.lat,drop.lng],{icon:markerIcon(L,'drop','E')}).addTo(map).bindPopup('Destino de entrega');points.push([drop.lat,drop.lng])}
   if(points.length>=2){try{const coords=points.map(p=>p[1]+','+p[0]).join(';'),r=await fetch('https://router.project-osrm.org/route/v1/driving/'+coords+'?overview=full&geometries=geojson');const j=await r.json();if(j.code==='Ok'&&j.routes?.[0]){L.geoJSON(j.routes[0].geometry,{style:{color:'#2868e8',weight:6,opacity:.88}}).addTo(map);const km=(j.routes[0].distance/1000).toFixed(2);const mins=Math.max(1,Math.round(j.routes[0].duration/60));const meta=document.getElementById('saRiderRouteMeta');if(meta)meta.textContent=km+' km · '+mins+' min estimados'}}catch{}}
  }
  if(points.length)map.fitBounds(L.latLngBounds(points).pad(.18));
  setTimeout(()=>map.invalidateSize(),150);
 }catch(e){el.innerHTML='<div class="sa-map-fallback">Mapa no disponible. Verifica tu conexión a internet.</div>'}
}
export async function mountAdminMap({elementId='saAdminMap',locations=[],orders=[]}={}){
 const el=document.getElementById(elementId);if(!el)return;
 try{
  const L=await leaflet();if(!document.getElementById(elementId))return;
  if(adminMap){adminMap.remove();adminMap=null}
  const map=L.map(el).setView(OBREGON,12);adminMap=map;
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap'}).addTo(map);
  const pts=[];
  for(const r of locations){if(!Number.isFinite(Number(r.latitude))||!Number.isFinite(Number(r.longitude)))continue;
   const p=[Number(r.latitude),Number(r.longitude)];pts.push(p);
   L.marker(p,{icon:markerIcon(L,'rider','SA')}).addTo(map).bindPopup('Repartidor · '+new Date(r.updated_at).toLocaleTimeString('es-MX')+'<br>Precisión ±'+Math.round(Number(r.accuracy_meters)||0)+' m');
  }
  const active=orders.filter(o=>!['delivered','completed','cancelled'].includes(o.status)).slice(0,8);
  for(const order of active){
   const pickup=await geocode(order.pickup_address),drop=await geocode(order.delivery_address);
   if(pickup){const p=[pickup.lat,pickup.lng];pts.push(p);L.marker(p,{icon:markerIcon(L,'pickup','R')}).addTo(map).bindPopup('Recoger · '+String(order.order_code||order.id).slice(0,24))}
   if(drop){const p=[drop.lat,drop.lng];pts.push(p);L.marker(p,{icon:markerIcon(L,'drop','E')}).addTo(map).bindPopup('Entregar · '+String(order.order_code||order.id).slice(0,24))}
  }
  if(pts.length)map.fitBounds(L.latLngBounds(pts).pad(.2));
  const count=document.getElementById('saAdminMapCount');if(count)count.textContent=locations.length+' repartidor(es) con ubicación reciente';
  setTimeout(()=>map.invalidateSize(),150);
 }catch(e){el.innerHTML='<div class="sa-map-fallback">Mapa no disponible. Verifica tu conexión a internet.</div>'}
}
