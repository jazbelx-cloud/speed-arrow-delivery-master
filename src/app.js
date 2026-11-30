import {load,db,update,exportData,importData,resetDemo} from "./store.js?v=20261129-rider-admin-actions-1";
import {statuses,canTransition,nextStatuses,nextId,addActivity,riderForOrder,availableRiders,reassignRejectedOrder,validateOrder} from "./domain.js";
import {recommendDispatch} from "./smart-dispatch.js";
import {createOsrmRouteProvider} from "./route-adapter.js";
import {runRouteDiagnostic} from "./route-diagnostics.js";
import {evaluateLiveGrouping} from "./live-grouping.js";
import {markAllNotificationsRead,unreadNotificationCount,notificationForAssignment,notificationForRejection,notificationForOrderStatus,notificationForRiderResponse} from "./notifications.js";
import {enqueueSyncEvent,pendingSyncEvents,exportSyncBatch,acknowledgeSyncEvents,recordSyncFailure} from "./sync-outbox.js";
import {normalizeSupabaseConfig,createDeliverySupabaseAdapter} from "./supabase-client.js?v=20261129-rider-admin-actions-1";
import {mountAdminMap} from "./live-map.js?v=20261130-mapbox-2";
load();
const app=document.querySelector("#app"),pageTitle=document.querySelector("#pageTitle"),modalRoot=document.querySelector("#modalRoot"),toastEl=document.querySelector("#toast");
let currentView="overview",toastTimer,adminRefreshTimer=null,selectedRiderId="",sessionAccessToken="",sessionRefreshToken="",sessionExpiresAt=null,remoteRiderOffers=[],remoteDispatchMonitor={},remoteRiderApplications=[],remoteOpsSnapshot=null,remoteIntegrationSnapshot=null,riderApplicationFilter="all",adminSessionUser=null;
const groupingResults=new Map();
const money=n=>"$"+Number(n||0).toLocaleString("es-MX",{minimumFractionDigits:2,maximumFractionDigits:2});
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const pill=(text,cls="")=>`<span class="pill ${cls}">${esc(text)}</span>`;
const statusClass=s=>["delivered","available","active"].includes(s)?"green":["cancelled","offline","maintenance","suspended"].includes(s)?"red":["pending","preparing","ready","assigned"].includes(s)?"amber":"";
function toast(msg){toastEl.textContent=msg;toastEl.className="toast";clearTimeout(toastTimer);toastTimer=setTimeout(()=>{toastEl.textContent="";toastEl.className=""},2600)}
function intro(h,p,action,label){return `<div class="intro"><div><h2>${h}</h2><p>${p}</p></div>${action?`<button class="btn" data-action="${action}">＋ ${label}</button>`:""}</div>`}
function table(headers,rows){return `<div class="tablebox"><div class="table-scroll"><table><thead><tr>${headers.map(h=>`<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.length?rows.join(""):`<tr><td colspan="${headers.length}"><div class="empty">No hay registros.</div></td></tr>`}</tbody></table></div></div>`}
function row(cells){return `<tr>${cells.map((c,i)=>`<td>${i===0?`<strong>${c}</strong>`:c}</td>`).join("")}</tr>`}
function merchantsOptions(selected=""){return db().merchants.map(m=>`<option value="${m.id}" ${m.id===selected?"selected":""}>${esc(m.name)}</option>`).join("")}
function ridersOptions(selected=""){return db().riders.filter(r=>r.active&&r.status==="available").map(r=>`<option value="${r.id}" ${r.id===selected?"selected":""}>${esc(r.name)} · ${r.id}</option>`).join("")}
function render(){
 const d=db();document.querySelector("#orderCount").textContent=d.orders.filter(o=>!["delivered","cancelled"].includes(o.status)).length;const n=document.querySelector("#notificationCount");if(n)n.textContent=unreadNotificationCount(d);
 const titles={overview:"Resumen operativo",orders:"Pedidos",dispatch:"Despacho",riders:"Repartidores",merchants:"Comercios",integrations:"Negocios e integraciones",vehicles:"Vehículos",activity:"Actividad",notifications:"Notificaciones",riderInbox:"App del repartidor · demostración",sync:"Sincronización",settings:"Datos y respaldo"};
 pageTitle.textContent=titles[currentView];document.querySelectorAll("#nav button").forEach(b=>b.classList.toggle("active",b.dataset.view===currentView));
 const views={overview:overview,orders:orders,dispatch:dispatch,riders:riders,merchants:merchants,integrations:integrationsView,vehicles:vehicles,activity:activity,notifications:notifications,riderInbox:riderInbox,sync:syncView,settings:settings};
 app.innerHTML=views[currentView]();document.querySelector("#sidebar").classList.remove("open");if(currentView==="integrations"&&sessionAccessToken&&adminSessionUser&&!remoteIntegrationSnapshot)refreshAdminIntegrations({silent:true});if(currentView==="overview"&&sessionAccessToken&&adminSessionUser)refreshAdminLiveMap();
}

async function refreshAdminLiveMap(){
 const el=document.getElementById("saAdminMap");if(!el)return;
 const cfg=db().meta?.supabasePublicConfig;
 if(!cfg?.url||!cfg?.anonKey||!sessionAccessToken){el.innerHTML='<div class="sa-map-fallback">Inicia sesión para consultar el mapa operativo.</div>';return}
 try{
  const response=await fetch(cfg.url+"/functions/v1/rider-location",{headers:{apikey:cfg.anonKey,Authorization:"Bearer "+sessionAccessToken}});
  const body=await response.json();if(!response.ok)throw new Error(body.error||"No se pudieron consultar ubicaciones");
  await mountAdminMap({locations:body.locations||[],orders:remoteOpsSnapshot?.orders||[]});
  const count=document.getElementById("saAdminMapCount");if(count)count.textContent=(body.locations||[]).length+" repartidor(es) con ubicación reciente · consulta "+new Date(body.fetchedAt).toLocaleTimeString("es-MX");
 }catch(error){el.innerHTML='<div class="sa-map-fallback">Mapa pendiente de configurar: '+esc(error.message||error)+'</div>'}
}

function remoteOperationsPanel(){
 if(!sessionAccessToken||!adminSessionUser)return `<div class="panel"><h3>Centro operativo · datos reales</h3><p class="muted">Inicia sesión como administrador para consultar los registros reales de Supabase.</p><button class="btn" data-action="admin-login">Conectar panel live</button></div>`;
 const s=remoteOpsSnapshot||{},riders=s.riders||[],orders=s.orders||[],routes=s.routes||[],offers=s.offers||[];
 const activeOrders=orders.filter(o=>!["delivered","cancelled","completed"].includes(o.status));
 const availableRiders=riders.filter(r=>r.onboarding_status==="approved"&&r.availability_status==="available");
 const orderRows=orders.slice(0,6).map(o=>row([esc(o.order_code||o.id),pill(o.status||"—",statusClass(o.status)),esc(o.assigned_rider_id||"Sin asignar"),o.requested_at?new Date(o.requested_at).toLocaleString("es-MX"):"—"]));
 const riderRows=riders.slice(0,6).map(r=>row([esc(r.legal_name||"Sin nombre"),pill(r.onboarding_status||"—",r.onboarding_status==="approved"?"green":"amber"),pill(r.availability_status||"—",statusClass(r.availability_status)),esc(r.phone||"—")]));
 return `<div class="panel"><div class="record-head"><div><h3>Centro operativo · datos reales de Supabase</h3><p class="muted">Sesión: ${esc(adminSessionUser.email||adminSessionUser.userId)} · actualización automática cada 15 s · solo lectura</p></div><button class="btn secondary small" data-action="admin-refresh">Actualizar ahora</button></div><div class="stats">${[[ "Pedidos activos",activeOrders.length ],["Repartidores aprobados",riders.filter(r=>r.onboarding_status==="approved").length],["Disponibles",availableRiders.length],["Rutas",routes.length],["Ofertas",offers.length]].map(x=>`<div class="stat"><small>${x[0]}</small><strong>${x[1]}</strong></div>`).join("")}</div><div class="panel sa-admin-map-panel"><div class="record-head"><div><h3>Mapa en vivo · repartidores</h3><p id="saAdminMapCount" class="muted">Consultando ubicaciones recientes…</p></div><span class="pill green">GPS</span></div><div id="saAdminMap" class="sa-map"></div><p class="muted">Solo se muestran ubicaciones recibidas en los últimos 120 segundos.</p></div><div class="grid"><div><h4>Pedidos recientes · servidor</h4>${table(["Pedido","Estado","Repartidor","Solicitado"],orderRows)}</div><div><h4>Repartidores · servidor</h4>${table(["Nombre","Registro","Disponibilidad","Teléfono"],riderRows)}</div></div><p class="muted">Última consulta: ${s.fetchedAt?new Date(s.fetchedAt).toLocaleString("es-MX"):"Esperando primera consulta"} · ${s.fetchedAt?"Datos consultados con la sesión autenticada":"Sin datos cargados"}</p></div>`;
}
function overview(){
 const d=db(),active=d.orders.filter(o=>!["delivered","cancelled"].includes(o.status)).length,avail=d.riders.filter(r=>r.active&&r.status==="available").length,rev=d.orders.filter(o=>o.status==="delivered").reduce((a,o)=>a+Number(o.amount),0);
 return `${remoteOperationsPanel()}${intro("Vista general","Indicadores calculados con los datos guardados en este dispositivo.")}<div class="notice"><strong>ALMACENAMIENTO LOCAL</strong>Los cambios se guardan en este navegador. No están sincronizados con otros dispositivos ni con un servidor.</div><div class="stats">${[["Pedidos activos",active,"No entregados ni cancelados"],["Repartidores disponibles",avail,"Con perfil activo"],["Comercios registrados",d.merchants.length,"En este dispositivo"],["Importe entregado",money(rev),"Suma de pedidos entregados"]].map(x=>`<div class="stat"><small>${x[0]}</small><strong>${x[1]}</strong><em>${x[2]}</em></div>`).join("")}</div><div class="grid"><div class="panel"><h3>Estados de pedidos</h3>${Object.entries(statuses).filter(([k])=>d.orders.some(o=>o.status===k)).map(([k,v])=>`<div class="activity-item">${v} <b style="float:right">${d.orders.filter(o=>o.status===k).length}</b></div>`).join("")||'<div class="empty">Aún no hay pedidos.</div>'}</div><div class="panel"><h3>Actividad reciente</h3>${d.activity.slice(0,5).map(a=>`<div class="activity-item"><strong>${esc(a.title)}</strong><p>${esc(a.detail)}</p><time>${new Date(a.at).toLocaleString("es-MX")}</time></div>`).join("")||'<div class="empty">Todavía no hay movimientos.</div>'}</div></div>`;
}
function serverOrdersView(){
 const s=remoteOpsSnapshot||{},items=s.orders||[];
 const labels={requested:"Solicitado",pending:"Pendiente",accepted:"Aceptado",preparing:"En preparación",ready:"Listo",assigned:"Asignado",picked_up:"Recolectado",on_route:"En camino",delivered:"Entregado",completed:"Completado",cancelled:"Cancelado"};
 const rows=items.map(o=>{
  const pickup=typeof o.pickup_address==="object"?[o.pickup_address?.address,o.pickup_address?.city].filter(Boolean).join(", "):String(o.pickup_address||"—");
  const delivery=typeof o.delivery_address==="object"?[o.delivery_address?.address,o.delivery_address?.city].filter(Boolean).join(", "):String(o.delivery_address||"—");
  const amount=o.price_total_cents!=null?money(Number(o.price_total_cents)/100):"Por cotizar";
  return row([esc(o.order_code||o.id),pill(labels[o.status]||o.status,statusClass(o.status)),esc(o.recipient_name||"—"),esc(o.recipient_phone||"—"),esc(pickup||"—"),esc(delivery||"—"),amount,o.requested_at?new Date(o.requested_at).toLocaleString("es-MX"):"—"]);
 });
 return `<div class="panel"><div class="record-head"><div><h3>Pedidos reales · Supabase</h3><p class="muted">Fuente: servidor · solo lectura · ${items.length} registros</p></div><button class="btn secondary small" data-action="admin-refresh">Actualizar</button></div>${table(["Folio","Estado","Destinatario","Teléfono","Origen","Destino","Importe","Solicitado"],rows)}<p class="muted">Los pedidos se consultan desde la base de datos. Las acciones de cambio de estado y asignación se habilitarán después de conectar sus operaciones seguras del servidor.</p></div>`;
}
function orders(){
 if(sessionAccessToken&&adminSessionUser)return `${intro("Gestión de pedidos","Consulta los pedidos reales registrados en SPEED ARROW.")}${serverOrdersView()}`;
 const d=db();
 return `${intro("Gestión de pedidos","Crea pedidos, consulta sus datos y controla sus estados.","new-order","Nuevo pedido")}<div class="notice"><strong>MODO LOCAL</strong>Estos pedidos pertenecen únicamente a este navegador; inicia sesión para consultar los registros del servidor.</div><div class="toolbar"><input id="orderSearch" class="field" placeholder="Buscar ID, cliente o comercio"><select id="orderFilter"><option value="">Todos los estados</option>${Object.entries(statuses).map(([k,v])=>`<option value="${k}">${v}</option>`).join("")}</select></div><div id="orderList">${orderCards(d.orders)}</div>`;
}
function orderCards(items){
 if(!items.length)return '<div class="panel empty">No hay pedidos que coincidan con la búsqueda.</div>';
 return `<div class="cards">${items.map(o=>{const merchant=db().merchants.find(m=>m.id===o.merchantId)?.name||"Comercio eliminado";return `<div class="record"><div class="record-head"><div><h3>${esc(o.id)} · ${esc(merchant)}</h3><p>${esc(o.customer)} · ${esc(o.destination)}</p></div>${pill(statuses[o.status]||o.status,statusClass(o.status))}</div><div class="kv"><div>Importe<b>${money(o.amount)}</b></div><div>Repartidor<b>${esc(riderForOrder(db(),o))}</b></div><div>Coordenadas destino<b>${esc(coordinateLabel(o.latitude,o.longitude))}</b></div></div><div class="record-actions"><button class="btn secondary small" data-action="edit-order" data-id="${o.id}">Ver / editar</button>${nextStatuses(o.status).length?`<button class="btn small" data-action="advance-order" data-id="${o.id}">Avanzar estado</button>`:""}${o.status==="ready"&&!o.riderId?`<button class="btn small" data-action="assign-order" data-id="${o.id}">Asignar</button>`:""}</div></div>`}).join("")}</div>`;
}
function groupingReadiness(d){
 const ready=d.orders.filter(o=>o.status==="ready"&&!o.riderId),pairs=[];
 for(let i=0;i<ready.length;i++)for(let j=i+1;j<ready.length;j++){
  const a=ready[i],b=ready[j],ma=d.merchants.find(m=>m.id===a.merchantId),mb=d.merchants.find(m=>m.id===b.merchantId);
  const missing=[];
  if(!ma?.originCoordinates&&!coordinateLabel(ma?.latitude,ma?.longitude).includes(","))missing.push(`origen de ${a.id}`);
  if(!mb?.originCoordinates&&!coordinateLabel(mb?.latitude,mb?.longitude).includes(","))missing.push(`origen de ${b.id}`);
  if(!a.destinationCoordinates&&!coordinateLabel(a.latitude,a.longitude).includes(","))missing.push(`destino de ${a.id}`);
  if(!b.destinationCoordinates&&!coordinateLabel(b.latitude,b.longitude).includes(","))missing.push(`destino de ${b.id}`);
  const riders=d.riders.filter(r=>r.active&&["available","busy"].includes(r.status)&&r.vehicleId&&r.currentCoordinates&&d.vehicles.some(v=>v.id===r.vehicleId&&["available","busy"].includes(v.status)));
  if(!riders.length)missing.push("repartidor elegible con posición reportada");
  if(!d.meta?.routeProvider?.baseUrl)missing.push("proveedor de rutas no configurado");
  pairs.push({a,b,missing,riders});
 }
 return pairs;
}
function candidateSequencePanel(d){
 const plans=Array.isArray(d.dispatchPlans)?d.dispatchPlans:[];
 const active=plans.filter(p=>!['accepted','completed','exhausted','cancelled'].includes(p.status));
 const history=plans.slice().reverse().slice(0,12);
 return `<div class="panel"><h3>Secuencia de candidatos y seguimiento · ${active.length} procesos activos</h3><p class="muted">Prepara candidatos en orden. Las verificaciones son declaraciones del operador con evidencia capturada; esta pantalla local no consulta GPS, rutas ni capacidad externa.</p>${history.length?history.map(p=>{const order=d.orders.find(o=>o.id===p.orderId),current=p.candidates.find(c=>c.status==='offered')||p.candidates.find(c=>c.status==='queued');return `<div class="activity-item"><div class="notification-head"><strong>${esc(p.orderId)} · ${esc(order?.customer||'Pedido')}</strong>${pill(({offered:'Oferta pendiente',accepted:'Aceptada',exhausted:'Sin candidatos',completed:'Completada',cancelled:'Cancelada'})[p.status]||p.status,p.status==='accepted'?'green':p.status==='exhausted'?'red':'amber')}</div><p>Actual: ${esc(current?.riderName||'—')} · Candidatos: ${p.candidates.length} · Intentos: ${p.attempts||0}</p><p class="muted">Ruta: ${esc(p.routeProvider)} · ${p.distanceKm} km · ${p.durationMinutes} min · Evidencia: ${esc(p.evidence)}</p><div class="record-actions">${p.status==='offered'?`<button class="btn secondary small" data-action="advance-local-offer" data-id="${esc(p.id)}">Simular vencimiento (demo)</button>`:''}${sessionAccessToken&&!p.remoteOfferId?`<button class="btn small" data-action="publish-remote-sequence" data-id="${esc(p.id)}">Enviar secuencia a Supabase</button>`:''}${p.remoteOfferId?`<span class="pill green">Oferta remota: ${esc(p.remoteOfferId)}</span><button class="btn secondary small" data-action="monitor-remote-order" data-id="${esc(p.id)}" ${sessionAccessToken?"":"disabled"}>Actualizar estado remoto</button>`:''}${p.candidates.map((c,i)=>`<span class="pill ${c.status==='accepted'?'green':c.status==='rejected'?'red':c.status==='offered'?'amber':'gray'}">${i+1}. ${esc(c.riderName)} · ${esc(c.status)}</span>`).join(' ')}${remoteDispatchMonitor[p.id]?`<div class="remote-monitor"><p><strong>Servidor:</strong> ${esc(remoteDispatchMonitor[p.id].order?.status||'—')} · Repartidor asignado: ${esc(remoteDispatchMonitor[p.id].order?.assigned_rider_id||'—')}</p><p><strong>Ofertas:</strong> ${remoteDispatchMonitor[p.id].offers.map(o=>`${esc(o.rider_id)}: ${esc(o.status)}${o.response_reason?` (${esc(o.response_reason)})`:''}`).join(' · ')||'Sin ofertas'}</p><p><strong>Cola:</strong> ${remoteDispatchMonitor[p.id].candidates.map(c=>`${esc(c.position)}. ${esc(c.rider_id)} · ${esc(c.status)}`).join(' · ')||'Sin candidatos'}</p><small class="muted">Consulta ${new Date(remoteDispatchMonitor[p.id].fetchedAt).toLocaleString('es-MX')}</small></div>`:''}</div></div>`}).join(''):'<div class="empty">Todavía no hay secuencias preparadas.</div>'}</div>`;
}
function prepareCandidateSequence(orderId){
 const d=db(),order=d.orders.find(o=>o.id===orderId);
 if(!order||order.status!=='ready'||order.riderId){toast('Solo puedes preparar una secuencia para un pedido listo y sin asignar.');return}
 const candidates=availableRiders(d).filter(r=>r.id!==order.riderId);
 if(!candidates.length){toast('No hay candidatos elegibles con menos de dos pedidos activos y vehículo operativo.');return}
 const options=[{value:'',label:'— Sin candidato —'},...candidates.map(r=>({value:r.id,label:`${r.name} · ${r.id}`}))];
 const fields=[{name:'candidate1',label:'1 · Primer candidato',required:true,full:true,options:options.slice(1)},{name:'candidate2',label:'2 · Alternativa',full:true,options},{name:'candidate3',label:'3 · Alternativa',full:true,options},{name:'routeVerified',label:'Ruta revisada por operador',full:true,options:[{value:'yes',label:'Sí, revisada'},{value:'no',label:'No verificada'}]},{name:'vehicleVerified',label:'Vehículo y capacidad revisados',full:true,options:[{value:'yes',label:'Sí, compatibles'},{value:'no',label:'No verificados'}]},{name:'routeProvider',label:'Fuente de ruta / proveedor',required:true,full:true},{name:'distanceKm',label:'Distancia de ruta (km)',type:'number',min:0,required:true},{name:'durationMinutes',label:'Duración estimada (min)',type:'number',min:0,required:true},{name:'evidence',label:'Referencia o evidencia revisada',textarea:true,full:true}];
 openModal(`Preparar secuencia · ${orderId}`,'Solo registra evidencia realmente revisada. Si ruta o vehículo no están verificados, el sistema bloqueará la oferta.',fields,{candidate1:candidates[0].id,candidate2:'',candidate3:'',routeVerified:'no',vehicleVerified:'no',routeProvider:d.meta?.routeProvider?.baseUrl||'Revisión manual',distanceKm:'',durationMinutes:'',evidence:''},f=>{
  const ids=[f.candidate1,f.candidate2,f.candidate3].filter(Boolean);
  if(new Set(ids).size!==ids.length)return 'No repitas el mismo repartidor en la secuencia.';
  if(ids.some(id=>!candidates.some(r=>r.id===id)))return 'Uno de los candidatos ya no es elegible.';
  if(f.routeVerified!=='yes'||f.vehicleVerified!=='yes')return 'Bloqueado: confirma ruta y compatibilidad del vehículo antes de ofertar.';
  if(!String(f.evidence||'').trim())return 'Agrega una referencia concreta de la evidencia revisada.';
  const distance=Number(f.distanceKm),duration=Number(f.durationMinutes);if(!Number.isFinite(distance)||distance<=0||!Number.isFinite(duration)||duration<=0)return 'Distancia y duración deben ser mayores que cero.';
  update(st=>{st.dispatchPlans=Array.isArray(st.dispatchPlans)?st.dispatchPlans:[];const plan={id:`DP-${Date.now()}`,orderId,candidates:ids.map((id,i)=>({riderId:id,riderName:st.riders.find(r=>r.id===id)?.name||id,position:i+1,status:i===0?'offered':'queued'})),status:'offered',attempts:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+45000).toISOString(),routeProvider:f.routeProvider.trim(),distanceKm:distance,durationMinutes:duration,evidence:f.evidence.trim(),routeVerified:true,vehicleVerified:true};st.dispatchPlans.push(plan);const rider=st.riders.find(r=>r.id===ids[0]),o=st.orders.find(x=>x.id===orderId);o.riderId=rider.id;o.status='assigned';o.riderResponse='pending';rider.status='busy';if(rider.vehicleId){const v=st.vehicles.find(x=>x.id===rider.vehicleId);if(v)v.status='busy'}addActivity(st,'Secuencia de despacho creada',`${orderId}: oferta inicial a ${rider.name}; ${ids.length-1} alternativas en cola. Evidencia: ${plan.evidence}`);notificationForAssignment(st,o,rider,`local-sequence:${plan.id}:1`);queueSyncEvent(st,'dispatch.sequence.created',orderId,'operator','local-operator',{planId:plan.id,candidateIds:ids,routeVerified:true,vehicleVerified:true});});return '';
 });
}
function advanceLocalOffer(planId,force=false){
 let outcome='';update(st=>{const plan=st.dispatchPlans?.find(p=>p.id===planId);if(!plan||plan.status!=='offered'){outcome='La secuencia ya no tiene una oferta pendiente.';return}if(!force&&plan.expiresAt&&Date.now()<Date.parse(plan.expiresAt)){outcome='La oferta todavía no vence. El TTL local es de 45 segundos.';return}const order=st.orders.find(o=>o.id===plan.orderId);if(!order||order.status!=='assigned'){outcome='El pedido ya no tiene una asignación activa.';return}const previous=order.riderId?st.riders.find(r=>r.id===order.riderId):null;if(previous&&!st.orders.some(o=>o.id!==order.id&&o.riderId===previous.id&&!['delivered','cancelled'].includes(o.status))){previous.status='available';if(previous.vehicleId){const v=st.vehicles.find(x=>x.id===previous.vehicleId);if(v&&v.status==='busy')v.status='available'}}const current=plan.candidates.find(c=>c.status==='offered');if(current)current.status='expired';order.riderId='';order.riderResponse='pending';const next=plan.candidates.find(c=>c.status==='queued'&&availableRiders(st,order.id).some(r=>r.id===c.riderId));if(!next){plan.status='exhausted';plan.updatedAt=new Date().toISOString();order.status='ready';addActivity(st,'Secuencia agotada',`${order.id}: no quedan candidatos elegibles; pedido devuelto a Listo.`);outcome='No quedan candidatos elegibles. El pedido sigue activo en la cola.';return}next.status='offered';plan.attempts++;plan.updatedAt=new Date().toISOString();plan.expiresAt=new Date(Date.now()+45000).toISOString();const rider=st.riders.find(r=>r.id===next.riderId);order.riderId=rider.id;order.status='assigned';rider.status='busy';if(rider.vehicleId){const v=st.vehicles.find(x=>x.id===rider.vehicleId);if(v)v.status='busy'}notificationForAssignment(st,order,rider,`local-sequence:${plan.id}:${plan.attempts}`);addActivity(st,'Oferta avanzada a siguiente candidato',`${order.id}: ${rider.name}. El pedido del cliente permanece activo.`);queueSyncEvent(st,'dispatch.offer.advanced',order.id,'operator','local-operator',{planId:plan.id,riderId:rider.id,attempt:plan.attempts});outcome=`Oferta local avanzada a ${rider.name}.`;});render();toast(outcome||'Secuencia actualizada.');
}
async function publishRemoteSequence(planId){
 const plan=db().dispatchPlans?.find(p=>p.id===planId);
 if(!plan||plan.status!=='offered'||!plan.candidates?.length){toast('La secuencia local no está lista para publicarse.');return}
 const cfg=db().meta?.supabasePublicConfig;
 if(!cfg?.url||!cfg?.anonKey||!sessionAccessToken){toast('Configura Supabase y verifica una sesión de operador primero.');return}
 const d=db(),order=d.orders.find(o=>o.id===plan.orderId);
 if(!order){toast('No se encontró el pedido local.');return}
 const fields=[{name:'remoteOrderId',label:'ID del pedido en delivery_orders',required:true,full:true},...plan.candidates.map((c,i)=>({name:`remoteRider${i}`,label:`ID remoto de ${c.riderName}`,required:true,full:true}))];
 const values={remoteOrderId:'',...Object.fromEntries(plan.candidates.map((c,i)=>[`remoteRider${i}`,'']))};
 openModal('Publicar secuencia remota','Mapea explícitamente los IDs locales a los IDs reales de Supabase. Esta acción crea una cola remota y la primera oferta; no modifica el pedido local ni sincroniza estados locales.',fields,values,async f=>{
  const remoteOrderId=f.remoteOrderId.trim();const remoteRiderIds=plan.candidates.map((c,i)=>String(f[`remoteRider${i}`]||'').trim());
  if(!remoteOrderId||remoteRiderIds.some(x=>!x))return 'Completa todos los IDs remotos.';
  if(new Set(remoteRiderIds).size!==remoteRiderIds.length)return 'Los IDs remotos de repartidor deben ser únicos.';
  const candidates=plan.candidates.map((c,i)=>{const rider=d.riders.find(r=>r.id===c.riderId),vehicle=d.vehicles.find(v=>v.id===rider?.vehicleId);return {riderId:remoteRiderIds[i],routeVerified:true,vehicleVerified:true,evidence:{distanceMeters:Math.round(Number(plan.distanceKm)*1000),durationSeconds:Math.round(Number(plan.durationMinutes)*60),vehicleCapacityUnits:Number(vehicle?.maxLoadUnits||0),orderLoadUnits:Number(order.loadUnits||0),vehicleId:String(vehicle?.remoteId||vehicle?.id||''),routeProvider:String(plan.routeProvider||'operator-reviewed')}}});
  if(candidates.some(c=>!c.evidence.vehicleId||!Number.isFinite(c.evidence.vehicleCapacityUnits)||c.evidence.vehicleCapacityUnits<=0||!Number.isFinite(c.evidence.orderLoadUnits)||c.evidence.orderLoadUnits<=0||c.evidence.orderLoadUnits>c.evidence.vehicleCapacityUnits))return 'Falta capacidad de vehículo válida o la carga supera la capacidad. Completa los datos antes de publicar.';
  try{
   const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:sessionAccessToken});
   const session=await adapter.verifySession();
   const queued=await adapter.queueCandidates({orderId:remoteOrderId,candidates});
   const offerId=crypto.randomUUID();
   const offered=await adapter.createOffer({offerId,orderId:remoteOrderId,riderId:remoteRiderIds[0],ttlSeconds:45});
   update(st=>{const saved=st.dispatchPlans?.find(x=>x.id===planId);if(saved){saved.remoteOrderId=remoteOrderId;saved.remoteOfferId=offerId;saved.remoteStatus='offered';saved.remotePublishedAt=new Date().toISOString();saved.remoteUserId=session.userId;}addActivity(st,'Secuencia publicada en Supabase',`${remoteOrderId} · ${queued.queued||candidates.length} candidatos · oferta ${offerId}`)});
   render();toast(`Oferta remota creada. ID: ${offerId}`);return '';
  }catch(error){return `Supabase rechazó la operación: ${error.message||error}. Si la cola se guardó pero falló la oferta, revisa delivery_assignment_candidate_queue antes de reintentar.`}
 });
}

function serverDispatchView(){
 const s=remoteOpsSnapshot||{},orders=s.orders||[],riders=s.riders||[],vehicles=s.vehicles||[],routes=s.routes||[];
 const eligible=orders.filter(o=>["pending","scheduled","searching_rider"].includes(o.status)&&!o.assigned_rider_id);
 const active=orders.filter(o=>["searching_rider","assigned","accepted","at_pickup","picked_up","in_transit","at_delivery"].includes(o.status));
 const cards=eligible.map(o=>{
  const pickup=typeof o.pickup_address==="object"?[o.pickup_address?.address,o.pickup_address?.city].filter(Boolean).join(", "):String(o.pickup_address||"");
  const destination=typeof o.delivery_address==="object"?[o.delivery_address?.address,o.delivery_address?.city].filter(Boolean).join(", "):String(o.delivery_address||"");
  const busy=o.status==="searching_rider";
  return `<article class="dispatch-order-card"><div class="dispatch-order-head"><div><strong>${esc(o.order_code||o.id)}</strong><p>${esc(o.recipient_name||"Destinatario sin nombre")} · ${esc(o.recipient_phone||"Sin teléfono")}</p></div>${pill(o.status==="searching_rider"?"Buscando repartidor":o.status==="scheduled"?"Programado":"Pendiente",busy?"amber":"gray")}</div><div class="dispatch-order-address"><div><small>Origen</small><span>${esc(pickup||"No especificado")}</span></div><div><small>Destino</small><span>${esc(destination||"No especificado")}</span></div></div><div class="dispatch-order-foot"><small>${o.scheduled_at?"Programado: "+new Date(o.scheduled_at).toLocaleString("es-MX"):"Listo para despacho"}</small><button class="btn ${busy?"secondary":""} small" data-action="admin-start-dispatch" data-id="${o.id}">${busy?"Continuar búsqueda":"Buscar repartidor"}</button></div></article>`;
 }).join("");
 const activeRows=active.map(o=>row([esc(o.order_code||o.id),pill(o.status,statusClass(o.status)),esc(riders.find(r=>r.id===o.assigned_rider_id)?.legal_name||"Sin asignar"),esc(vehicles.find(v=>v.id===o.assigned_vehicle_id)?.registration_number||"Sin vehículo"),`<button class="btn secondary small" data-action="admin-monitor-dispatch" data-id="${o.id}">Ver ofertas</button>`]));
 return `<div class="panel"><div class="record-head"><div><h3>Centro de despacho · Supabase</h3><p class="muted">Pedidos pendientes: ${eligible.length} · operaciones validadas por servidor</p></div><button class="btn secondary small" data-action="admin-refresh">Actualizar</button></div><div class="stats">${[[ "Repartidores aprobados",riders.filter(r=>r.onboarding_status==="approved").length ],["Disponibles",riders.filter(r=>r.onboarding_status==="approved"&&r.availability_status==="available").length],["Vehículos activos",vehicles.filter(v=>v.status==="active"&&v.route_enabled).length],["Rutas activas",routes.filter(r=>!["completed","cancelled"].includes(r.status)).length]].map(x=>`<div class="stat"><small>${x[0]}</small><strong>${x[1]}</strong></div>`).join("")}</div><h4>Pedidos listos para asignación</h4><div class="dispatch-order-list">${cards||'<div class="empty">No hay pedidos pendientes de asignación.</div>'}</div><h4>Pedidos en operación</h4>${table(["Pedido","Estado","Repartidor","Vehículo","Seguimiento"],activeRows)}<p class="muted">Al iniciar la búsqueda, Supabase construye la cola con repartidores aprobados y vehículos elegibles. Se envía una oferta al repartidor; la asignación definitiva ocurre cuando este la acepta. No se asigna directamente desde el panel.</p></div>`;
}
function dispatch(){
 if(sessionAccessToken&&adminSessionUser)return `${intro("Centro de despacho","Supervisa la cola real de pedidos y la capacidad de la flota.")}${serverDispatchView()}`;
 return `${intro("Centro de despacho","Inicia sesión para consultar la cola de despacho real.")}<div class="notice"><strong>MODO LOCAL</strong>Las recomendaciones y secuencias de esta vista son demostraciones locales y no despachan pedidos reales. Inicia sesión para consultar el servidor.</div>`;
}
function serverRidersView(){
 const s=remoteOpsSnapshot||{},items=s.riders||[],vehicles=s.vehicles||[];
 const vehicleFor=r=>vehicles.find(v=>v.rider_id===r.id);
 const cards=items.map(r=>{
  const v=vehicleFor(r);
  const action=r.onboarding_status==="approved"?`<button class="btn secondary small" data-action="admin-rider-status" data-id="${r.id}" data-status="suspend">Suspender</button>`:r.onboarding_status==="suspended"?`<button class="btn small" data-action="admin-rider-status" data-id="${r.id}" data-status="reactivate">Reactivar</button>`:"";
  return `<article class="rider-admin-card"><div class="rider-admin-top"><div><h4>${esc(r.legal_name||"Sin nombre")}</h4><p>${esc(r.phone||"Sin teléfono")}</p></div>${pill(r.onboarding_status||"—",r.onboarding_status==="approved"?"green":"amber")}</div><div class="rider-admin-details"><div><small>Disponibilidad</small>${pill(r.availability_status||"—",statusClass(r.availability_status))}</div><div><small>Vehículo</small><strong>${esc(v?(({motorcycle:"Motocicleta",car:"Automóvil",bicycle:"Bicicleta"})[v.vehicle_type]||v.vehicle_type):"Sin vehículo")}</strong></div></div><div class="record-actions">${action}</div></article>`;
 }).join("");
 return `<div class="panel"><div class="record-head"><div><h3>Directorio real · Supabase</h3><p class="muted">Servidor · ${items.length} perfil${items.length===1?"":"es"} · consulta y acciones auditadas</p></div><button class="btn secondary small" data-action="admin-refresh">Actualizar</button></div><div class="rider-admin-list">${cards||'<div class="empty">No hay repartidores registrados.</div>'}</div><p class="muted">La aprobación y revisión de solicitudes se realiza en el módulo autenticado superior. Desde este directorio puedes suspender o reactivar perfiles mediante operaciones verificadas y auditadas por el servidor.</p></div>`;
}
function riders(){
 const d=db();
 const remote=sessionAccessToken&&adminSessionUser;
 return `${intro("Directorio de repartidores",remote?"Consulta los perfiles reales registrados en SPEED ARROW.":"Administra perfiles locales y recibe solicitudes autenticadas desde Supabase.",remote?null:"new-rider",remote?"":"Registro local (demo)")}<div class="panel"><h3>Registro oficial de repartidores</h3><p class="muted">Este formulario crea una cuenta autenticada y registra el perfil y vehículo en JAZBELX DELIVERY NETWORK. Las solicitudes quedan pendientes de aprobación.</p><div class="record-actions"><button class="btn" data-action="remote-rider-register">Registrar repartidor en Supabase</button><span class="muted">Ciudad de operación: Ciudad Obregón</span></div></div>${adminRiderReviewPanel()}${remote?serverRidersView():`<div class="notice"><strong>MODO LOCAL</strong>Los perfiles mostrados abajo son datos de este navegador, no el directorio oficial del servidor.</div><div class="cards">${d.riders.map(r=>`<div class="record"><div class="record-head"><div><h3>${esc(r.name)}</h3><p>${r.id} · ${esc(r.phone||"Sin teléfono")}</p></div>${pill(r.active?(r.status==="available"?"Disponible":r.status==="busy"?"Ocupado":"Desconectado"):"Suspendido",r.active?statusClass(r.status):"red")}</div><div class="kv"><div>Vehículo<b>${esc(d.vehicles.find(v=>v.id===r.vehicleId)?.type||"Sin asignar")}</b></div><div>Última posición<b>${esc(coordinateLabel(r.latitude,r.longitude))}</b></div></div><div class="record-actions"><button class="btn secondary small" data-action="edit-rider" data-id="${r.id}">Editar</button><button class="btn secondary small" data-action="toggle-rider" data-id="${r.id}">${r.active?"Suspender":"Activar"}</button><button class="btn secondary small" data-action="rider-status" data-id="${r.id}">Disponibilidad</button></div></div>`).join("")||'<div class="panel empty">Registra el primer repartidor.</div>'}</div>`}`;
}
function adminRiderReviewPanel(){
 const cfg=db().meta?.supabasePublicConfig||{};
 const filterOptions=["all","applicant","under_review","approved","rejected","suspended"].map(x=>`<option value="${x}" ${riderApplicationFilter===x?"selected":""}>${({all:"Todas",applicant:"Pendientes",under_review:"En revisión",approved:"Aprobadas",rejected:"Rechazadas",suspended:"Suspendidas"})[x]}</option>`).join("");
 const rows=remoteRiderApplications.map(r=>`<div class="record"><div class="record-head"><div><h3>${esc(r.legal_name||"Sin nombre")}</h3><p>${esc(r.phone||"Sin teléfono")} · ${esc(r.rider_id)}</p><small class="muted">${r.created_at?new Date(r.created_at).toLocaleString("es-MX"):"Fecha no disponible"}</small></div>${pill(r.onboarding_status||"desconocido",r.onboarding_status==="approved"?"green":r.onboarding_status==="rejected"?"red":"amber")}</div><div class="activity-item">${(r.vehicles||[]).map(v=>`<p><b>${esc(({motorcycle:"Motocicleta",car:"Automóvil",bicycle:"Bicicleta"})[v.vehicle_type]||v.vehicle_type)}</b> · ${esc([v.make,v.model,v.model_year].filter(Boolean).join(" ")||"Sin marca/modelo")} · ${esc(v.registration_number||"Sin placa")} · ${esc(v.status||"")}</p>`).join("")||"Sin vehículo asociado"}</div>${["applicant","under_review"].includes(r.onboarding_status)?`<div class="record-actions"><button class="btn" data-action="review-rider" data-id="${esc(r.rider_id)}" data-decision="approve">Aprobar y habilitar vehículo</button><button class="btn danger" data-action="review-rider" data-id="${esc(r.rider_id)}" data-decision="reject">Rechazar solicitud</button></div>`:""}</div>`).join("");
 return `<div class="panel"><div class="record-head"><div><h3>Revisión administrativa · Supabase</h3><p class="muted">Solo platform_owner / platform_admin pueden consultar y resolver solicitudes. El permiso lo valida el servidor, no la interfaz.</p></div>${adminSessionUser?pill("Sesión verificada","green"):pill("Sin sesión admin","amber")}</div>${!cfg.url||!cfg.anonKey?`<div class="record-actions"><p class="muted">La conexión pública de Supabase todavía no está configurada en este navegador.</p><button class="btn" data-action="supabase-config">Configurar conexión Supabase</button></div>`:!sessionAccessToken?`<button class="btn" data-action="admin-login">Iniciar sesión de propietario</button>`:`<div class="record-actions"><span class="muted">${esc(adminSessionUser?.email||"Sesión autenticada")}</span><span class="muted">Actualización automática cada 15 s</span><button class="btn secondary small" data-action="admin-refresh">Actualizar ahora</button><button class="btn secondary small" data-action="admin-logout">Cerrar sesión</button></div><div class="form-field" style="max-width:260px;margin:14px 0"><label for="riderApplicationFilter">Filtrar solicitudes</label><select id="riderApplicationFilter">${filterOptions}</select></div><p class="muted">${remoteRiderApplications.length} solicitudes cargadas en este navegador.</p>${rows||'<div class="empty">No hay solicitudes en este filtro. Pulsa Actualizar solicitudes.</div>'}`}</div>`;
}
const ADMIN_SESSION_KEY="speed_arrow_admin_session_v1";
function saveAdminSession(signed){
 sessionAccessToken=signed.accessToken;sessionRefreshToken=signed.refreshToken||sessionRefreshToken;sessionExpiresAt=signed.expiresAt||null;
 try{sessionStorage.setItem(ADMIN_SESSION_KEY,JSON.stringify({refreshToken:sessionRefreshToken,expiresAt:sessionExpiresAt}));}catch{}
}
function clearAdminSession(){
 sessionAccessToken="";sessionRefreshToken="";sessionExpiresAt=null;
 try{sessionStorage.removeItem(ADMIN_SESSION_KEY);}catch{}
}
async function ensureAdminSession(){
 const cfg=db().meta?.supabasePublicConfig;
 if(!sessionAccessToken){
  let saved=null;try{saved=JSON.parse(sessionStorage.getItem(ADMIN_SESSION_KEY)||"null")}catch{}
  if(!saved?.refreshToken)throw new Error("La sesión terminó. Inicia sesión nuevamente.");
  sessionRefreshToken=saved.refreshToken;sessionExpiresAt=saved.expiresAt||null;
  const temp=createDeliverySupabaseAdapter({config:cfg,accessToken:"temporary-registration-token-placeholder-000000000000000000000000000000"});
  const renewed=await temp.refreshSession(sessionRefreshToken);saveAdminSession(renewed);
 }
 if(sessionExpiresAt && sessionExpiresAt<=Math.floor(Date.now()/1000)+60){
  const temp=createDeliverySupabaseAdapter({config:cfg,accessToken:"temporary-registration-token-placeholder-000000000000000000000000000000"});
  const renewed=await temp.refreshSession(sessionRefreshToken);saveAdminSession(renewed);
 }
 const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:sessionAccessToken});
 adminSessionUser=await adapter.verifySession();return adapter;
}
function stopAdminAutoRefresh(){if(adminRefreshTimer){clearInterval(adminRefreshTimer);adminRefreshTimer=null}}
function startAdminAutoRefresh(){stopAdminAutoRefresh();adminRefreshTimer=setInterval(()=>{if((sessionAccessToken||sessionRefreshToken)&&!document.hidden)refreshAdminRiders({silent:true})},15000)}
async function restoreAdminSession(){
 try{
  const adapter=await ensureAdminSession();
  startAdminAutoRefresh();
  try{const result=await adapter.listRiderApplications(riderApplicationFilter);remoteRiderApplications=result?.applications||[];}catch(error){console.warn("No se pudieron cargar solicitudes:",error);}
  try{remoteOpsSnapshot=await adapter.loadOperationalSnapshot();}catch(error){console.warn("No se pudo cargar el resumen operativo:",error);}
  render();
 }catch(error){clearAdminSession();adminSessionUser=null;console.warn("No se pudo restaurar sesión administrativa:",error);}
}

async function adminLogin(){
 const cfg=db().meta?.supabasePublicConfig;if(!cfg?.url||!cfg?.anonKey){toast("Configura primero Supabase.");return}
 openModal("Acceso administrativo SPEED ARROW","Inicia sesión con la cuenta propietaria. La contraseña no se almacena y el token vive solo en memoria.",[{name:"email",label:"Correo del propietario",type:"email",required:true},{name:"password",label:"Contraseña",type:"password",required:true}],{},async f=>{
  try{
   const anonAdapter=createDeliverySupabaseAdapter({config:cfg,accessToken:"temporary-registration-token-placeholder-000000000000000000000000000000"});
   const signed=await anonAdapter.signIn(f);saveAdminSession(signed);
   const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:sessionAccessToken});
   adminSessionUser=await adapter.verifySession();
   startAdminAutoRefresh();
   try{const result=await adapter.listRiderApplications(riderApplicationFilter);remoteRiderApplications=result?.applications||[];}catch(error){console.warn("Solicitudes no disponibles:",error);}
   try{remoteOpsSnapshot=await adapter.loadOperationalSnapshot();}catch(error){console.warn("Resumen operativo no disponible:",error);}
   render();toast(`Sesión iniciada: ${adminSessionUser.email||adminSessionUser.userId}`);return "";
  }catch(error){stopAdminAutoRefresh();clearAdminSession();adminSessionUser=null;return `No se pudo validar acceso de propietario: ${error.message||error}`;}
 });
}
async function refreshAdminRiders(options={}){try{const adapter=await ensureAdminSession();const result=await adapter.listRiderApplications(riderApplicationFilter);remoteRiderApplications=result?.applications||[];remoteOpsSnapshot=await adapter.loadOperationalSnapshot();render();if(!options.silent)toast(`${remoteRiderApplications.length} solicitudes consultadas.`)}catch(error){if(!options.silent)toast(`El servidor denegó la consulta: ${error.message||error}`)}}
async function monitorAdminDispatch(orderId){
 if(!sessionAccessToken||!adminSessionUser){toast("Inicia sesión como administrador.");return;}
 try{
  const adapter=await ensureAdminSession();
  const result=await adapter.monitorOrderOffers(orderId);
  const order=result?.order||{};
  const offers=result?.offers||[];
  const labels={pending:"Pendiente",accepted:"Aceptada",rejected:"Rechazada",expired:"Vencida",withdrawn:"Retirada",superseded:"Sustituida"};
  const details=offers.length?offers.map((o,i)=>`${i+1}. ${labels[o.status]||o.status} · ${o.offered_at?new Date(o.offered_at).toLocaleTimeString("es-MX"):""}${o.response_reason?" · "+o.response_reason:""}`).join("\\n"):"Todavía no hay ofertas registradas para este pedido.";
  alert(`Seguimiento de ${order.order_code||order.id||"pedido"}\\nEstado: ${order.status||"—"}\\n\\n${details}`);
 }catch(error){toast("No se pudo consultar el seguimiento: "+(error.message||error));}
}
async function startAdminDispatch(orderId){
 if(!sessionAccessToken||!adminSessionUser){toast("Inicia sesión como administrador para despachar.");return;}
 if(!confirm("¿Iniciar la búsqueda de repartidor para este pedido? Supabase validará perfil, disponibilidad, vehículo y capacidad. Se enviará una oferta; no se asignará hasta que el repartidor la acepte."))return;
 try{
  const adapter=await ensureAdminSession();
  const result=await adapter.startDeliveryDispatch({orderId,ttlSeconds:45});
  if(result?.offer_created)toast("Oferta enviada al siguiente repartidor elegible. Esperando aceptación.");
  else if(result?.existing_offer)toast("Este pedido ya tiene una oferta pendiente.");
  else if(result?.reason==="no_eligible_candidate"||result?.reason==="no_candidate")toast("No hay repartidores y vehículos elegibles en este momento.");
  else toast("Solicitud de despacho procesada por el servidor.");
  await refreshAdminRiders();
 }catch(error){toast("No se pudo iniciar el despacho: "+(error.message||error));}
}
async function adminSetRiderOperationalStatus(riderId,action,reason=null){
 try{
  const adapter=await ensureAdminSession();
  await adapter.setRiderOperationalStatus({riderId,action,reason});
  toast(action==="suspend"?"Repartidor suspendido en el servidor.":"Repartidor reactivado; permanece desconectado.");
  await refreshAdminRiders();
 }catch(error){toast(`No se pudo completar la operación: ${error.message||error}`)}
}
async function requestAdminRiderStatus(riderId,action){
 if(action==="suspend"){
  openModal("Suspender repartidor","Se desconectará y sus vehículos quedarán fuera de servicio. No se permite si tiene pedidos o rutas activos.",[{name:"reason",label:"Motivo de suspensión",textarea:true,required:true,full:true}],{},async f=>{
   if(!String(f.reason||"").trim())return "Indica el motivo de la suspensión.";
   await adminSetRiderOperationalStatus(riderId,"suspend",f.reason.trim());return "";
  });
  return;
 }
 if(action==="reactivate"){
  if(!confirm("¿Solicitar la reactivación? El servidor volverá a validar documentos, seguro e inspecciones. Si todo está correcto, quedará aprobado pero desconectado."))return;
  await adminSetRiderOperationalStatus(riderId,"reactivate");
 }
}
async function decideAdminRider(riderId,decision){
 const execute=async reason=>{try{const adapter=createDeliverySupabaseAdapter({config:db().meta.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.verifySession();const result=await adapter.reviewRiderApplication({riderId,decision,reason});toast(decision==="approve"?"Solicitud aprobada; vehículo habilitado en servidor.":"Solicitud rechazada y motivo auditado en servidor.");await refreshAdminRiders();return result}catch(error){toast(`El servidor no confirmó la decisión: ${error.message||error}`)}};
 if(decision==="approve"){if(!confirm("¿Aprobar esta solicitud y habilitar su vehículo para rutas?"))return;await execute(null);return}
 openModal("Rechazar solicitud","El motivo quedará registrado en la bitácora administrativa.",[{name:"reason",label:"Motivo del rechazo",textarea:true,required:true,full:true}],{},async f=>{if(!f.reason.trim())return "Indica el motivo del rechazo.";await execute(f.reason.trim());return ""});
}
function toCoordinate(value){return value===""||value===undefined||value===null?null:Number(value)}
function validateCoordinatePair(lat,lng,label){
 const hasLat=lat!==""&&lat!==undefined&&lat!==null,hasLng=lng!==""&&lng!==undefined&&lng!==null;
 if(hasLat!==hasLng)return `Captura latitud y longitud del ${label}, o deja ambos campos vacíos.`;
 if(!hasLat)return "";
 const a=Number(lat),b=Number(lng);
 if(!Number.isFinite(a)||a< -90||a>90)return "La latitud debe estar entre -90 y 90.";
 if(!Number.isFinite(b)||b< -180||b>180)return "La longitud debe estar entre -180 y 180.";
 return "";
}
function coordinateLabel(lat,lng){return lat!==null&&lat!==undefined&&lng!==null&&lng!==undefined&&lat!==""&&lng!==""&&Number.isFinite(Number(lat))&&Number.isFinite(Number(lng))?`${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`:"Sin coordenadas verificadas"}
function merchants(){
 const d=db();
 return `${intro("Comercios afiliados","Administra comercios y registra coordenadas verificadas para calcular rutas.","new-merchant","Agregar comercio")}${table(["ID","Comercio","Tipo","Zona","Coordenadas","Estado","Acción"],d.merchants.map(m=>row([m.id,m.name,m.type,m.zone,coordinateLabel(m.latitude,m.longitude),pill(m.active?"Activo":"Suspendido",m.active?"green":"red"),`<button class="btn secondary small" data-action="edit-merchant" data-id="${m.id}">Editar</button>`])))}`;
}
async async async function refreshAdminIntegrations(options={}){
 try{
  const adapter=await ensureAdminSession();
  remoteIntegrationSnapshot=await adapter.loadMerchantIntegrations();
  if(currentView==="integrations")render();
  if(!options.silent)toast("Cartera de negocios e integraciones actualizada.");
 }catch(error){
  remoteIntegrationSnapshot={error:String(error.message||error),merchants:[],apps:[]};
  if(currentView==="integrations")render();
  if(!options.silent)toast("No se pudo consultar el módulo: "+(error.message||error));
 }
}
async function runMerchantAdminAction(payload){const adapter=await ensureAdminSession();return adapter.manageMerchant(payload)}
function newIntegratedMerchant(){
 const apps=remoteIntegrationSnapshot?.apps||[];if(!apps.length){toast("No hay aplicaciones disponibles.");return}
 openModal("Registrar negocio integrado","El alta crea el negocio, su primera sucursal y una instalación pendiente.",[
 {name:"appCode",label:"Aplicación",options:apps.map(x=>({value:x.app_code,label:x.display_name+" · "+x.app_code})),required:true},
 {name:"legalName",label:"Razón social",required:true},{name:"tradeName",label:"Nombre comercial",required:true},
 {name:"externalAccountId",label:"ID de cuenta de origen",required:true},{name:"externalBranchId",label:"ID de sucursal de origen",required:true},
 {name:"branchName",label:"Nombre de la sucursal",required:true},{name:"installationName",label:"Nombre de instalación",required:true},
 {name:"contactName",label:"Contacto"},{name:"contactPhone",label:"Teléfono"},{name:"address",label:"Dirección en JSON",textarea:true,full:true,required:true},
 {name:"latitude",label:"Latitud",type:"number"},{name:"longitude",label:"Longitud",type:"number"},{name:"environment",label:"Entorno",options:[{value:"production",label:"Producción"},{value:"sandbox",label:"Pruebas"}]}
 ],{appCode:apps[0].app_code,environment:"production",installationName:"Rice Box POS"},async f=>{let address;try{address=JSON.parse(f.address)}catch{return "La dirección debe ser JSON válido"};try{await runMerchantAdminAction({...f,action:"create_merchant",address,latitude:f.latitude===""?null:Number(f.latitude),longitude:f.longitude===""?null:Number(f.longitude)});remoteIntegrationSnapshot=null;await refreshAdminIntegrations({silent:true});return ""}catch(e){return e.message||"Error al registrar"}})
}
function newIntegratedBranch(merchantId){
 const apps=remoteIntegrationSnapshot?.apps||[];openModal("Agregar sucursal","La sucursal y su instalación quedarán pendientes de aprobación.",[
 {name:"appCode",label:"Aplicación",options:apps.map(x=>({value:x.app_code,label:x.display_name+" · "+x.app_code})),required:true},
 {name:"externalBranchId",label:"ID de sucursal de origen",required:true},{name:"branchName",label:"Nombre",required:true},{name:"installationName",label:"Instalación",required:true},
 {name:"contactName",label:"Contacto"},{name:"contactPhone",label:"Teléfono"},{name:"address",label:"Dirección en JSON",textarea:true,full:true,required:true},
 {name:"latitude",label:"Latitud",type:"number"},{name:"longitude",label:"Longitud",type:"number"},{name:"environment",label:"Entorno",options:[{value:"production",label:"Producción"},{value:"sandbox",label:"Pruebas"}]}
 ],{appCode:apps[0]?.app_code,environment:"production",installationName:"POS"},async f=>{let address;try{address=JSON.parse(f.address)}catch{return "La dirección debe ser JSON válido"};try{await runMerchantAdminAction({...f,action:"create_branch",merchantId,address,latitude:f.latitude===""?null:Number(f.latitude),longitude:f.longitude===""?null:Number(f.longitude)});remoteIntegrationSnapshot=null;await refreshAdminIntegrations({silent:true});return ""}catch(e){return e.message||"Error al crear sucursal"}})
}
function approveIntegratedInstallation(merchantId,installationId){if(!confirm("¿Aprobar y activar comercio, sucursal e instalación?"))return;runMerchantAdminAction({action:"approve",merchantId,installationId}).then(async()=>{remoteIntegrationSnapshot=null;await refreshAdminIntegrations({silent:true});toast("Integración activada")}).catch(e=>toast(e.message||"No se pudo aprobar"))}
function issueIntegratedCredential(installationId){
 openModal("Emitir credencial API","La clave completa se mostrará una sola vez. Guárdala en el sistema conectado.",[{name:"scopes",label:"Permisos separados por coma"}],{scopes:"deliveries:quote,deliveries:create,deliveries:read},async f=>{
 const allowed=["deliveries:quote","deliveries:create","deliveries:read","deliveries:cancel","payments:checkout","webhooks:manage"];const scopes=[...new Set(f.scopes.split(",").map(x=>x.trim()).filter(Boolean))];if(!scopes.length||scopes.some(x=>!allowed.includes(x)))return "Permisos no válidos";
 try{const out=await runMerchantAdminAction({action:"issue_credential",installationId,scopes});const row=Array.isArray(out.result)?out.result[0]:out.result;modalRoot.innerHTML="";openModal("Credencial creada · guardar ahora","La clave completa no volverá a mostrarse.",[{name:"apiKey",label:"API key",full:true}],{apiKey:row.api_key},async()=>{await navigator.clipboard?.writeText(row.api_key).catch(()=>{});remoteIntegrationSnapshot=null;await refreshAdminIntegrations({silent:true});return ""});return ""}catch(e){return e.message||"No se pudo emitir credencial"}
 })
}
function integrationsView(){
 if(!sessionAccessToken||!adminSessionUser)return `<div class="panel"><h3>Negocios e integraciones</h3><p class="muted">Inicia sesión con tu cuenta administrativa para consultar la cartera real.</p><button class="btn" data-action="admin-login">Conectar panel live</button></div>`;
 const s=remoteIntegrationSnapshot||{},merchants=s.merchants||[],apps=s.apps||[];
 const installations=merchants.flatMap(m=>(m.locations||[]).flatMap(l=>l.installations||[]));
 const credentials=installations.flatMap(x=>x.credentials||[]);
 const devices=installations.flatMap(x=>x.devices||[]);
 const statusLabel=x=>({active:"Activo",pending:"Pendiente",suspended:"Suspendido",revoked:"Revocado",closed:"Cerrado",inactive:"Inactiva"})[x]||x||"—";
 const rows=merchants.map(m=>{
  const locations=m.locations||[],ins=locations.flatMap(l=>l.installations||[]);
  return row([`<strong>${esc(m.trade_name)}</strong><small class="muted">${esc(m.legal_name)}</small>`,pill(statusLabel(m.status),m.status==="active"?"green":m.status==="suspended"?"red":"amber"),String(locations.length),String(ins.length),ins.length?ins.map(x=>esc(x.app_name)+" · "+statusLabel(x.status)).join("<br>"):"Sin integración"]);
 });
 const appRows=apps.map(x=>row([esc(x.display_name),esc(x.app_code),pill(statusLabel(x.status),x.status==="active"?"green":"amber")]));
 const locationCards=merchants.flatMap(m=>(m.locations||[]).map(l=>`<article class="integration-card"><div class="integration-head"><div><strong>${esc(m.trade_name)} · ${esc(l.name)}</strong><p>${esc(m.legal_name)}</p></div>${pill(statusLabel(l.status),l.status==="active"?"green":"amber")}</div><p class="muted">${esc([l.contact_name,l.contact_phone].filter(Boolean).join(" · ")||"Sin contacto registrado")}</p>${(l.installations||[]).map(x=>`<div class="integration-install"><div class="integration-head"><strong>${esc(x.app_name)} · ${esc(x.installation_name)}</strong>${pill(statusLabel(x.status),x.status==="active"?"green":"amber")}</div><small>${esc(x.environment)} · ${esc(x.app_code)} · ${x.credentials.length} credencial(es) · ${x.devices.length} dispositivo(s)</small><div class="integration-actions">${x.status==="pending"?`<button class="btn small" data-action="integrated-approve" data-merchant="${m.id}" data-installation="${x.id}">Aprobar y activar</button>`:""}${x.status==="active"?`<button class="btn secondary small" data-action="integrated-credential" data-installation="${x.id}">Emitir API key</button>`:""}</div>${x.credentials.map(k=>`<p class="integration-key">${esc(k.key_prefix)}… · ${pill(statusLabel(k.status),k.status==="active"?"green":"amber")} · scopes: ${esc((k.scopes||[]).join(", "))}</p>`).join("")}${x.devices.map(d=>`<p class="muted">Dispositivo: ${esc(d.device_name||"Sin nombre")} · ${pill(statusLabel(d.status),d.status==="active"?"green":"amber")} · Última actividad: ${d.last_seen_at?new Date(d.last_seen_at).toLocaleString("es-MX"):"Sin actividad"}</p>`).join("")}</div>`).join("")||'<p class="muted">Sucursal sin instalación vinculada.</p>'}<button class="btn secondary small" data-action="integrated-branch-new" data-merchant="${m.id}">Agregar sucursal</button></article>`));
 return `<div class="panel"><div class="record-head"><div><h3>Negocios e integraciones · datos reales</h3><p class="muted">Consulta administrativa protegida · ${s.fetched_at? "Actualizado "+new Date(s.fetched_at).toLocaleString("es-MX"):"Esperando consulta"}</p></div><div><button class="btn secondary small" data-action="admin-integrations-refresh">Actualizar</button> <button class="btn small" data-action="integrated-merchant-new">Registrar negocio</button></div></div>${s.error?`<div class="notice warning">${esc(s.error)}</div>`:""}<div class="stats">${[["Comercios",merchants.length],["Sucursales",merchants.reduce((n,m)=>n+(m.locations||[]).length,0)],["Instalaciones",installations.length],["Credenciales activas",credentials.filter(x=>x.status==="active").length],["Dispositivos",devices.length]].map(x=>`<div class="stat"><small>${x[0]}</small><strong>${x[1]}</strong></div>`).join("")}</div><h4>Aplicaciones disponibles</h4>${table(["Aplicación","Código","Estado"],appRows)}<h4>Cartera de comercios</h4>${table(["Negocio","Estado","Sucursales","Instalaciones","Conexiones"],rows)}<h4>Detalle por sucursal</h4><div class="integration-list">${locationCards.join("")||'<div class="empty">Todavía no hay comercios registrados en Supabase.</div>'}</div><p class="muted">Las credenciales completas se muestran una sola vez; el sistema conserva únicamente su hash.</p></div>`;
}
function serverVehiclesView(){
 const s=remoteOpsSnapshot||{},items=s.vehicles||[],riders=s.riders||[];
 const riderName=id=>riders.find(r=>r.id===id)?.legal_name||"Sin repartidor vinculado";
 const rows=items.map(v=>row([esc(({motorcycle:"Motocicleta",car:"Automóvil",bicycle:"Bicicleta"})[v.vehicle_type]||v.vehicle_type),esc([v.make,v.model].filter(Boolean).join(" ")||"—"),esc(v.registration_number||"—"),esc(riderName(v.rider_id)),pill(v.status||"—",statusClass(v.status)),v.route_enabled?"Habilitado":"No habilitado"]));
 return `<div class="panel"><div class="record-head"><div><h3>Flota real · Supabase</h3><p class="muted">Servidor · ${items.length} vehículos · solo lectura</p></div><button class="btn secondary small" data-action="admin-refresh">Actualizar</button></div>${table(["Tipo","Marca / modelo","Placa","Repartidor","Estado","Rutas"],rows)}<p class="muted">La edición de vehículos y sus condiciones de seguridad se habilitará después de conectar validaciones y permisos administrativos.</p></div>`;
}
function vehicles(){
 if(sessionAccessToken&&adminSessionUser)return `${intro("Flota y vehículos","Consulta los vehículos reales registrados y su disponibilidad.")}${serverVehiclesView()}`;
 const d=db();
 return `${intro("Flota y vehículos","Vista local de demostración. Inicia sesión para consultar la flota oficial.","new-vehicle","Registrar vehículo")}<div class="notice"><strong>MODO LOCAL</strong>Estos vehículos pertenecen únicamente a este navegador.</div>${table(["ID","Tipo","Placa","Capacidad","Estado","Acción"],d.vehicles.map(v=>row([v.id,v.type,v.plate||"—",v.capacity,pill(({available:"Disponible",busy:"En servicio",maintenance:"Mantenimiento"})[v.status]||v.status,statusClass(v.status)),`<button class="btn secondary small" data-action="edit-vehicle" data-id="${v.id}">Editar</button>`]))) }`;
}
function activity(){
 return `${intro("Registro de actividad","Historial local de cambios realizados desde este navegador.")}<div class="panel">${db().activity.map(a=>`<div class="activity-item"><strong>${esc(a.title)}</strong><p>${esc(a.detail)}</p><time>${new Date(a.at).toLocaleString("es-MX")}</time></div>`).join("")||'<div class="empty">Todavía no hay actividad registrada.</div>'}</div>`;
}
function riderInbox(){
 const d=db(),riders=d.riders.filter(r=>r.active);
 if(!selectedRiderId||!riders.some(r=>r.id===selectedRiderId))selectedRiderId=riders[0]?.id||"";
 const rider=d.riders.find(r=>r.id===selectedRiderId);
 const assigned=rider?d.orders.filter(o=>o.riderId===rider.id&&["assigned","picked_up","on_route"].includes(o.status)):[];
 const pending=assigned.filter(o=>o.status==="assigned"&&o.riderResponse!=="accepted");
 return `${intro("App del repartidor","La bandeja remota requiere una sesión Supabase autenticada con membership activa de rol rider.")}<div class="panel"><h3>Ofertas remotas de mi cuenta</h3><p class="muted">Estas ofertas se consultan en el servidor usando la identidad autenticada; no dependen del selector local de perfiles.</p><div class="record-actions"><button class="btn" data-action="load-remote-rider-inbox" ${sessionAccessToken?"":"disabled"}>Consultar ofertas remotas</button><span class="muted">${sessionAccessToken?"Sesión disponible en memoria":"Inicia sesión desde Datos y respaldo"}</span></div>${remoteRiderOffers.length?remoteRiderOffers.map(o=>`<div class="activity-item"><strong>${esc(o.order_id)} · Oferta ${esc(o.offer_id)}</strong><p>${pill("Pendiente","amber")} · Vence ${new Date(o.expires_at).toLocaleString("es-MX")}</p><p class="muted">Estado servidor: ${esc(o.order?.status||"sin estado")} · Repartidor: ${esc(o.rider_id)}</p><div class="record-actions"><button class="btn small" data-action="respond-remote-offer" data-id="${esc(o.offer_id)}" data-response="accept">Aceptar oferta</button><button class="btn secondary small" data-action="respond-remote-offer" data-id="${esc(o.offer_id)}" data-response="reject">Rechazar oferta</button></div></div>`).join(""):'<div class="empty">No hay ofertas remotas cargadas. Consulta tu bandeja con una sesión de repartidor.</div>'}</div><div class="notice"><strong>DEMOSTRACIÓN LOCAL SEPARADA</strong>El simulador local permanece disponible abajo y no modifica las ofertas remotas.</div><div class="panel"><label for="riderProfile"><strong>Perfil de repartidor</strong></label><select id="riderProfile" class="field" style="margin-top:8px">${riders.map(r=>`<option value="${esc(r.id)}" ${r.id===selectedRiderId?"selected":""}>${esc(r.name)} · ${esc(r.id)}</option>`).join("")}</select><div class="stats" style="margin-top:14px"><div class="stat"><small>Asignaciones pendientes</small><strong>${pending.length}</strong></div><div class="stat"><small>Pedidos activos</small><strong>${assigned.length}</strong></div><div class="stat"><small>Disponibilidad</small><strong>${esc(rider?.status||"Sin perfil")}</strong></div></div></div><div class="panel"><h3>Mis pedidos · ${assigned.length}</h3>${assigned.length?assigned.map(o=>`<div class="activity-item"><strong>${esc(o.id)} · ${esc(o.customer)}</strong><p>${esc(o.origin||"Origen pendiente")} → ${esc(o.destination||"Destino pendiente")}</p><p>${pill(statuses[o.status]||o.status,statusClass(o.status))} ${pill(o.riderResponse==="accepted"?"Aceptado":o.riderResponse==="rejected"?"Rechazado":"Respuesta pendiente",o.riderResponse==="accepted"?"green":"amber")}</p>${o.status==="assigned"&&o.riderResponse!=="accepted"?`<div class="record-actions"><button class="btn small" data-action="rider-accept" data-id="${esc(o.id)}">Aceptar pedido</button><button class="btn secondary small" data-action="rider-inbox-reject" data-id="${esc(o.id)}">Rechazar asignación</button></div>`:""}</div>`).join(""):'<div class="empty">Este perfil no tiene pedidos asignados.</div>'}</div><div class="panel"><h3>Notificaciones de este perfil</h3>${(d.notifications||[]).filter(n=>n.recipientType==="rider"&&n.recipientId===rider?.id).slice(0,8).map(n=>`<div class="activity-item"><strong>${esc(n.title)}</strong><p>${esc(n.message)}</p><small class="muted">${new Date(n.createdAt).toLocaleString("es-MX")}</small></div>`).join("")||'<div class="empty">No hay avisos para este perfil.</div>'}</div>`;
}

function notifications(){
 const items=db().notifications||[];
 return `${intro("Centro de notificaciones","Avisos locales para el operador y registros dirigidos a repartidores. No son notificaciones push ni se envían a otros dispositivos.","mark-notifications-read","Marcar todas como leídas")}<div class="notice"><strong>CANAL DISPONIBLE: IN-APP LOCAL</strong>Los avisos se guardan en este navegador. Para avisar a repartidores en sus teléfonos será necesario conectar una API/backend y un servicio push.</div><div class="panel">${items.length?items.map(n=>`<div class="activity-item ${n.readAt?"notification-read":"notification-unread"}"><div class="notification-head"><strong>${esc(n.title)}</strong>${pill(n.readAt?"Leída":"Nueva",n.readAt?"gray":"amber")}</div><p>${esc(n.message)}</p><small class="muted">${esc(n.recipientType==="rider"?`Repartidor ${n.recipientId||""}`:"Operador")} · ${esc(n.orderId||"")} · ${new Date(n.createdAt).toLocaleString("es-MX")}</small></div>`).join(""):'<div class="empty">No hay notificaciones registradas.</div>'}</div>`;
}
function syncView(){
 const events=db().syncOutbox||[],pending=pendingSyncEvents(db());
 return `${intro("Bandeja de sincronización","Eventos operativos locales; puedes transmitirlos a Supabase con una sesión autenticada configurada.","export-sync","Exportar eventos pendientes")}<div class="notice"><strong>COLA LOCAL · SIN SERVIDOR</strong>Las aceptaciones, rechazos, asignaciones y cambios de estado se registran como eventos idempotentes. El backend deberá confirmar cada eventId antes de marcarlo como sincronizado.</div><div class="stats"><div class="stat"><small>Pendientes / con error</small><strong>${pending.length}</strong></div><div class="stat"><small>Confirmados</small><strong>${events.filter(e=>e.status==="acknowledged").length}</strong></div><div class="stat"><small>Total en cola</small><strong>${events.length}</strong></div></div><div class="panel"><h3>Eventos recientes</h3>${events.slice(0,40).map(e=>`<div class="activity-item"><strong>${esc(e.type)} · ${esc(e.aggregateId)}</strong><p>${esc(e.eventId)} · ${esc(e.actorType)} ${esc(e.actorId||"")}</p><small class="muted">${esc(e.status)} · intentos ${e.attempts} · ${new Date(e.occurredAt).toLocaleString("es-MX")}</small>${e.lastError?`<p class="muted">${esc(e.lastError)}</p>`:""}</div>`).join("")||'<div class="empty">Todavía no hay eventos de sincronización.</div>'}</div>`;
}
function queueSyncEvent(s,type,aggregateId,actorType,actorId,payload){
 enqueueSyncEvent(s,{eventId:`${type}:${aggregateId}:${Date.now()}:${Math.random().toString(36).slice(2,8)}`,type,aggregateId,actorType,actorId,payload});
}
function settings(){
 const cfg=db().meta?.supabasePublicConfig||{};
 return `${intro("Datos y respaldo","Administra el respaldo local y prepara una conexión autenticada con Supabase.")}<div class="notice"><strong>SEGURIDAD</strong>Solo se guarda la URL y la clave pública anon. El token de sesión se mantiene únicamente en memoria mientras esta página está abierta. Nunca introduzcas service_role ni claves secretas aquí.</div><div class="panel"><h3>Conexión Supabase</h3><p class="muted">Estado: ${cfg.url&&cfg.anonKey?pill("Configuración pública guardada","green"):pill("Sin configurar","amber")} · La conexión solo funciona con una sesión válida y una membership activa.</p><div class="kv"><div>Proyecto<b>${cfg.url?esc(new URL(cfg.url).host):"No configurado"}</b></div><div>Token de sesión<b>${sessionAccessToken?"Disponible en memoria":"No proporcionado"}</b></div></div><div class="record-actions"><button class="btn secondary" data-action="supabase-config">Configurar URL y clave pública</button><button class="btn" data-action="supabase-sync">Verificar sesión y sincronizar</button><button class="btn secondary" data-action="supabase-clear-session">Cerrar sesión local</button></div><p class="muted">La sincronización transmite solo eventos operativos de la bandeja. No sube pedidos completos ni cambia el estado autoritativo de pedidos en el servidor.</p></div><div class="panel"><h3>Respaldo de información</h3><p class="muted">Descarga un archivo JSON con pedidos, repartidores, comercios, vehículos y actividad.</p><button class="btn" data-action="export">Descargar respaldo</button><hr style="border:0;border-top:1px solid #edf0f5;margin:18px 0"><label class="muted">Importar respaldo JSON</label><input type="file" id="importFile" accept="application/json,.json" class="field" style="margin:8px 0 12px"><button class="btn secondary" data-action="import">Importar archivo</button></div><div class="panel"><h3>Restaurar datos de demostración</h3><p class="muted">Reemplaza los datos actuales por el conjunto de demostración original de la versión 0.2. Exporta primero si necesitas conservarlos.</p><button class="btn danger" data-action="reset">Restaurar demo</button></div>`;
}
function registerRiderOnline(){
 const cfg=db().meta?.supabasePublicConfig;
 if(!cfg?.url||!cfg?.anonKey){toast("Configura primero URL y clave pública de Supabase en Datos y respaldo.");currentView="settings";render();return}
 openModal("Solicitud de alta · SPEED ARROW","Completa tus datos personales, vehículo, cuenta para recibir pagos y foto de perfil. La CLABE se almacena en un registro privado.",[
  {name:"legalName",label:"Nombre completo",required:true,full:true},
  {name:"phone",label:"Teléfono",required:true},
  {name:"email",label:"Correo electrónico",type:"email",required:true},
  {name:"password",label:"Contraseña (mínimo 8 caracteres)",type:"password",required:true},
  {name:"vehicleType",label:"Vehículo",required:true,options:[{value:"motorcycle",label:"Motocicleta"},{value:"car",label:"Automóvil"},{value:"bicycle",label:"Bicicleta"}]},
  {name:"registrationNumber",label:"Placa / identificación (opcional)"},
  {name:"make",label:"Marca (opcional)"},{name:"model",label:"Modelo (opcional)"},
  {name:"modelYear",label:"Año (opcional)",type:"number",min:1900},
  {name:"bankName",label:"Banco",required:true},{name:"accountHolder",label:"Titular de la cuenta",required:true,full:true},
  {name:"clabe",label:"CLABE interbancaria (18 dígitos)",required:true},
  {name:"profilePhoto",label:"Foto de perfil",type:"file",accept:"image/jpeg,image/png,image/webp",required:true,help:"JPG, PNG o WEBP · máximo 5 MB",full:true}
 ],{},async f=>{
  if(f.legalName.trim().length<3)return "El nombre debe tener al menos 3 caracteres.";
  if(f.phone.replace(/\D/g,"").length<10)return "Captura un teléfono válido de al menos 10 dígitos.";
  if(f.password.length<8)return "La contraseña debe tener al menos 8 caracteres.";
  if(!/^\d{18}$/.test(String(f.clabe||"")))return "La CLABE debe contener exactamente 18 dígitos.";
  if(!f.profilePhoto||!f.profilePhoto.size)return "Selecciona una foto de perfil.";
  if(!["image/jpeg","image/png","image/webp"].includes(f.profilePhoto.type)||f.profilePhoto.size>5*1024*1024)return "La foto debe ser JPG, PNG o WEBP y pesar máximo 5 MB.";
  if(f.modelYear&&(!Number.isInteger(Number(f.modelYear))||Number(f.modelYear)<1900||Number(f.modelYear)>new Date().getFullYear()+1))return "El año del vehículo no es válido.";
  try{
   const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:"temporary-registration-token-placeholder-000000000000000000000000000000",fetchImpl:fetch});
   const result=await adapter.signUpRiderAccount({...f,profilePhoto:f.profilePhoto,emailRedirectTo:`${window.location.origin}/rider.html`});
   if(result.confirmationRequired)return "La cuenta fue creada, pero Supabase no emitió sesión porque exige confirmar el correo. Después de confirmar e iniciar sesión en el portal del repartidor, completa los datos bancarios y la foto desde Cuenta.";
   sessionAccessToken=result.accessToken;
   addActivity(db(),"Solicitud remota de repartidor registrada",`${f.legalName} · ${f.vehicleType} · ${result.registration?.rider_id||"registro confirmado"}`);
   toast("Solicitud enviada a SPEED ARROW. Queda pendiente de aprobación.");
   return "";
  }catch(error){return `No se pudo completar el registro: ${error.message||error}`}
 });
}

function configureSupabase(){
 const current=db().meta?.supabasePublicConfig||{};
 const defaults={url:"https://vznwhugakgeqxruhjldn.supabase.co",anonKey:"",...current};
 openModal("Configurar Supabase","Usa la URL del proyecto y la clave anon/public. No uses service_role ni claves secretas.",[{name:"url",label:"URL del proyecto Supabase",required:true,full:true},{name:"anonKey",label:"Clave anon / publishable",required:true,full:true}],defaults,f=>{let config;try{config=normalizeSupabaseConfig(f)}catch(e){return e.message}update(s=>{s.meta=s.meta||{};s.meta.supabasePublicConfig={url:config.url,anonKey:config.anonKey,configuredAt:new Date().toISOString()};addActivity(s,"Configuración pública Supabase guardada","Solo URL y clave pública; no se almacenó ningún token.")});return ""});
}
async function connectAndSync(){
 const cfg=db().meta?.supabasePublicConfig;
 if(!cfg?.url||!cfg?.anonKey){toast("Configura primero la URL y la clave pública de Supabase.");return}
 openModal("Sesión autenticada","Pega un access_token JWT obtenido de una sesión de usuario autenticada. Se utilizará solo en memoria y no se guardará.",[{name:"accessToken",label:"Access token de sesión",required:true,full:true}],{},async f=>{
  const token=f.accessToken.trim();
  if(token.length<30)return "El token parece incompleto.";
  sessionAccessToken=token;
  modalRoot.innerHTML="";toast("Verificando sesión de Supabase…");
  try{
   const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:sessionAccessToken});
   const user=await adapter.verifySession();
   const batch=exportSyncBatch(db());
   if(!batch.events.length){toast(`Sesión válida · ${user.email||user.userId} · No hay eventos pendientes.`);render();return}
   let result;
   try{result=await adapter.ingestEvents(batch)}catch(error){update(s=>recordSyncFailure(s,batch.events.map(e=>e.eventId),error.message));throw error}
   const accepted=[...(result.accepted||[]),...(result.duplicates||[])];
   update(s=>{acknowledgeSyncEvents(s,accepted);const rejected=(result.rejected||[]);for(const item of rejected){const ev=s.syncOutbox.find(e=>e.eventId===item.eventId);if(ev){ev.status="failed";ev.attempts=(ev.attempts||0)+1;ev.lastAttemptAt=new Date().toISOString();ev.lastError=item.code||"REJECTED"}}addActivity(s,"Sincronización Supabase",`${accepted.length} confirmados · ${(result.rejected||[]).length} rechazados · usuario ${user.userId}`)});
   render();toast(`Sincronización terminada: ${accepted.length} confirmados, ${(result.rejected||[]).length} rechazados.`);
  }catch(error){render();toast(`No se pudo conectar: ${error.message}`)}
  return "";
 });
}

function openModal(title,subtitle,fields,values={},onSave){
 modalRoot.innerHTML=`<div class="modal-backdrop"><form class="modal" id="dataForm"><h2>${title}</h2><p>${subtitle}</p><div class="form-grid">${fields.map(f=>`<div class="form-field ${f.full?"full":""}"><label for="${f.name}">${f.label}</label>${f.options?`<select id="${f.name}" name="${f.name}" ${f.required?"required":""}>${f.options.map(o=>`<option value="${esc(o.value)}" ${String(values[f.name]??f.value??"")===String(o.value)?"selected":""}>${esc(o.label)}</option>`).join("")}</select>`:f.textarea?`<textarea id="${f.name}" name="${f.name}" rows="3" ${f.required?"required":""}>${esc(values[f.name]??"")}</textarea>`:f.type==="file"?`<input id="${f.name}" name="${f.name}" type="file" accept="${f.accept||""}" ${f.required?"required":""}>${f.help?`<small class="muted">${esc(f.help)}</small>`:""}`:`<input id="${f.name}" name="${f.name}" type="${f.type||"text"}" value="${esc(values[f.name]??"")}" ${f.required?"required":""} ${f.min!==undefined?`min="${f.min}"`:""} ${f.type==="number"?`step="any"`:""}>`}</div>`).join("")}</div><div class="modal-actions"><button type="button" class="btn secondary" id="cancelModal">Cancelar</button><button class="btn" type="submit">Guardar</button></div></form></div>`;
 modalRoot.querySelector("#cancelModal").onclick=()=>modalRoot.innerHTML="";
 modalRoot.querySelector(".modal-backdrop").addEventListener("click",e=>{if(e.target.classList.contains("modal-backdrop"))modalRoot.innerHTML=""});
 modalRoot.querySelector("#dataForm").onsubmit=async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.target).entries());const err=await onSave(data);if(err){toast(err);return}if(modalRoot.innerHTML){modalRoot.innerHTML="";render();toast("Cambios guardados en este dispositivo.")}};
}
function newOrder(existing){
 const o=existing||{},d=db();
 const fields=[{name:"customer",label:"Nombre del cliente",required:true},{name:"phone",label:"Teléfono"},{name:"merchantId",label:"Comercio",required:true,full:true,options:d.merchants.map(m=>({value:m.id,label:m.name}))},{name:"destination",label:"Dirección de entrega",required:true,full:true},{name:"latitude",label:"Latitud destino (opcional)",type:"number"},{name:"longitude",label:"Longitud destino (opcional)",type:"number"},{name:"loadUnits",label:"Unidades de carga (requerido para agrupación)",type:"number",min:0,required:false},{name:"amount",label:"Importe del pedido (MXN)",type:"number",min:0,required:true},{name:"notes",label:"Indicaciones",textarea:true,full:true}];
 openModal(existing?"Editar pedido":"Crear pedido","Los datos se guardarán localmente. El nuevo pedido inicia como Pendiente.",fields,{...o,merchantId:o.merchantId||d.merchants[0]?.id,amount:o.amount??0},f=>{
  const err=validateOrder(f);if(err)return err;const coordError=validateCoordinatePair(f.latitude,f.longitude,"destino");if(coordError)return coordError;
  update(s=>{if(existing){Object.assign(s.orders.find(x=>x.id===existing.id),{...f,latitude:toCoordinate(f.latitude),longitude:toCoordinate(f.longitude),destinationCoordinates:toCoordinate(f.latitude)===null?null:{lat:toCoordinate(f.latitude),lng:toCoordinate(f.longitude)},loadUnits:toCoordinate(f.loadUnits),amount:Number(f.amount)});addActivity(s,`Pedido ${existing.id} editado`,`Datos del pedido actualizados.`)}else{const m=s.merchants.find(x=>x.id===f.merchantId);const item={id:nextId("SA",s.orders),...f,latitude:toCoordinate(f.latitude),longitude:toCoordinate(f.longitude),origin:m?.address||m?.name||"",originLatitude:toCoordinate(m?.latitude),originLongitude:toCoordinate(m?.longitude),originCoordinates:toCoordinate(m?.latitude)===null?null:{lat:toCoordinate(m.latitude),lng:toCoordinate(m.longitude)},loadUnits:toCoordinate(f.loadUnits),amount:Number(f.amount),status:"pending",riderId:"",createdAt:new Date().toISOString()};s.orders.unshift(item);addActivity(s,`Pedido ${item.id} creado`,`Cliente ${item.customer} · ${m?.name||"Comercio"}`)}});return "";
 });
}
function editRider(r){
 const d=db(),fields=[{name:"name",label:"Nombre completo",required:true},{name:"phone",label:"Teléfono"},{name:"vehicleId",label:"Vehículo asignado",options:[{value:"",label:"Sin vehículo"},...d.vehicles.map(v=>({value:v.id,label:`${v.id} · ${v.type}`}))]},{name:"latitude",label:"Última latitud reportada (opcional)",type:"number"},{name:"longitude",label:"Última longitud reportada (opcional)",type:"number"}];
 openModal(r?"Editar repartidor":"Registrar repartidor","La posición es manual y no equivale a GPS en tiempo real. El estado inicial de un perfil nuevo es Desconectado.",fields,r||{vehicleId:""},f=>{if(!f.name.trim())return "Escribe el nombre del repartidor.";const coordError=validateCoordinatePair(f.latitude,f.longitude,"repartidor");if(coordError)return coordError;f.latitude=toCoordinate(f.latitude);f.longitude=toCoordinate(f.longitude);f.currentCoordinates=f.latitude===null?null:{lat:f.latitude,lng:f.longitude};update(s=>{if(r){Object.assign(s.riders.find(x=>x.id===r.id),f)}else{const item={id:nextId("RD",s.riders),...f,status:"offline",active:true};s.riders.push(item);addActivity(s,`Repartidor ${item.id} registrado`,item.name)}});return ""});
}
function editMerchant(m){
 const fields=[{name:"name",label:"Nombre del comercio",required:true},{name:"type",label:"Tipo de comercio",required:true},{name:"zone",label:"Zona"},{name:"address",label:"Dirección / origen",full:true},{name:"latitude",label:"Latitud del comercio (opcional)",type:"number"},{name:"longitude",label:"Longitud del comercio (opcional)",type:"number"}];
 openModal(m?"Editar comercio":"Registrar comercio","Captura coordenadas obtenidas de una fuente confiable o confirmadas por el operador.",fields,m||{},f=>{if(!f.name.trim())return "Escribe el nombre del comercio.";const coordError=validateCoordinatePair(f.latitude,f.longitude,"comercio");if(coordError)return coordError;f.latitude=toCoordinate(f.latitude);f.longitude=toCoordinate(f.longitude);f.originCoordinates=f.latitude===null?null:{lat:f.latitude,lng:f.longitude};update(s=>{if(m)Object.assign(s.merchants.find(x=>x.id===m.id),f);else{const item={id:nextId("COM",s.merchants),...f,active:true};s.merchants.push(item);addActivity(s,`Comercio ${item.id} registrado`,item.name)}});return ""});
}
function editVehicle(v){
 const fields=[{name:"type",label:"Tipo de vehículo",required:true,options:["Motocicleta","Automóvil","Bicicleta","Van","Camioneta"].map(x=>({value:x,label:x}))},{name:"plate",label:"Placa / identificación"},{name:"capacity",label:"Categoría de capacidad",required:true,options:["Ligera","Mediana","Grande","Carga especial"].map(x=>({value:x,label:x}))},{name:"maxLoadUnits",label:"Capacidad máxima en unidades de carga",type:"number",min:0,required:false},{name:"status",label:"Estado",options:[{value:"available",label:"Disponible"},{value:"busy",label:"En servicio"},{value:"maintenance",label:"Mantenimiento"}]}];
 openModal(v?"Editar vehículo":"Registrar vehículo","La capacidad debe ser compatible con la carga antes de operar.",fields,v||{capacity:"Ligera",status:"available"},f=>{update(s=>{if(v)Object.assign(s.vehicles.find(x=>x.id===v.id),f);else{s.vehicles.push({id:nextId("VH",s.vehicles),...f});addActivity(s,"Vehículo registrado",f.type)}});return ""});
}

async function evaluateGrouping(aId,bId,riderId){
 const d=db(),first=d.orders.find(o=>o.id===aId),second=d.orders.find(o=>o.id===bId),rider=d.riders.find(r=>r.id===riderId),config=d.meta?.routeProvider;
 if(!first||!second||!rider){toast("No se encontraron los pedidos o repartidor.");return}
 toast("Calculando rutas y comparando recorridos…");
 const key=`${aId}::${bId}`;
 try{
  const result=await evaluateLiveGrouping({db:d,firstOrder:first,secondOrder:second,rider,config});
  groupingResults.set(key,result);
  update(s=>addActivity(s,result.accepted?"Agrupación evaluada: propuesta viable":"Agrupación evaluada: no viable",`${aId} + ${bId} · ${rider.name} · ${result.reason||`${Math.round(result.metrics.addedDistanceMeters)} m adicionales`}`));
  render();toast(result.accepted?"Propuesta calculada. Requiere aprobación del operador.":result.reason);
 }catch(error){groupingResults.set(key,{accepted:false,reason:error.message||"Error al evaluar"});render();toast(error.message||"No se pudo evaluar la agrupación.")}
}
async function approveGrouping(aId,bId,riderId){
 const d=db(),a=d.orders.find(o=>o.id===aId),b=d.orders.find(o=>o.id===bId),r=d.riders.find(x=>x.id===riderId),v=d.vehicles.find(x=>x.id===r?.vehicleId),result=groupingResults.get(`${aId}::${bId}`);
 if(!result?.accepted||!a||!b||!r||!v){toast("La propuesta ya no es válida. Evalúa nuevamente.");return}
 const active=d.orders.filter(o=>o.riderId===r.id&&["assigned","picked_up","on_route"].includes(o.status));
 if(a.status!=="ready"||b.status!=="ready"||a.riderId||b.riderId||!r.active||!["available","busy"].includes(r.status)||!["available","busy"].includes(v.status)||active.length>0||Number(a.loadUnits)+Number(b.loadUnits)>Number(v.maxLoadUnits)){
  toast("Cambió la disponibilidad o capacidad. Vuelve a evaluar.");return;
 }
 toast("Revalidando ruta y capacidad antes de aprobar…");
 const fresh=await evaluateLiveGrouping({db:d,firstOrder:a,secondOrder:b,rider:r,config:d.meta?.routeProvider});
 if(!fresh.accepted){groupingResults.set(`${aId}::${bId}`,fresh);render();toast(fresh.reason||"La propuesta dejó de ser viable.");return}
 if(!confirm(`¿Aprobar la agrupación ${aId} + ${bId} y asignar ambos pedidos a ${r.name}?`))return;
 update(s=>{const x=s.orders.find(o=>o.id===aId),y=s.orders.find(o=>o.id===bId),rider=s.riders.find(o=>o.id===riderId),vehicle=s.vehicles.find(o=>o.id===rider?.vehicleId);if(!x||!y||!rider||x.status!=="ready"||y.status!=="ready"||x.riderId||y.riderId)return;x.riderId=riderId;y.riderId=riderId;x.riderResponse="pending";y.riderResponse="pending";x.status="assigned";y.status="assigned";rider.status="busy";if(vehicle)vehicle.status="busy";addActivity(s,"Agrupación aprobada y asignada",`${aId} + ${bId} · ${rider.name} · aprobación manual`);queueSyncEvent(s,"order.assigned",aId,"operator","local-operator",{orderId:aId,riderId:riderId,groupId:`${aId}+${bId}`});queueSyncEvent(s,"order.assigned",bId,"operator","local-operator",{orderId:bId,riderId:riderId,groupId:`${aId}+${bId}`})});
 groupingResults.delete(`${aId}::${bId}`);render();toast("Agrupación aprobada y ambos pedidos asignados.");
}

async function testRouteProvider(){
 const d=db(),config=d.meta?.routeProvider;
 const order=d.orders.find(o=>o.status==="ready"&&!o.riderId);
 if(!config?.baseUrl){toast("Configura primero el proveedor de rutas.");return}
 if(!order){toast("Se necesita un pedido listo y sin asignar para la prueba.");return}
 const merchant=d.merchants.find(m=>m.id===order.merchantId);
 const rider=d.riders.find(r=>r.active&&["available","busy"].includes(r.status)&&r.currentCoordinates&&d.vehicles.some(v=>v.id===r.vehicleId&&["available","busy"].includes(v.status)));
 if(!rider||!merchant){toast("Faltan repartidor elegible o comercio.");return}
 toast("Consultando proveedor de rutas…");
 try{
  const result=await runRouteDiagnostic({config,rider,merchant,order});
  update(state=>addActivity(state,"Prueba real del proveedor de rutas",`${result.orderId} · ${result.riderId} · ${(result.distanceMeters/1000).toFixed(2)} km · ${Math.round(result.durationSeconds/60)} min · ${result.profile}`));
  toast(`Conexión correcta: ${(result.distanceMeters/1000).toFixed(2)} km · ${Math.round(result.durationSeconds/60)} min.`);
  render();
 }catch(error){update(state=>addActivity(state,"Error en prueba del proveedor de rutas",String(error.message||error)));toast(`No se pudo calcular: ${error.message||"error del proveedor"}`);render()}
}

function configureRouteProvider(){
 const current=db().meta?.routeProvider||{};
 const fields=[
  {name:"baseUrl",label:"URL base del servicio OSRM",required:true,full:true},
  {name:"profile",label:"Perfil de transporte",required:true,options:[{value:"driving",label:"Automóvil / conducción"},{value:"cycling",label:"Bicicleta"},{value:"walking",label:"A pie"}]},
  {name:"maxExistingOrderDelaySeconds",label:"Límite conservador de demora adicional (segundos)",type:"number",required:true,min:0}
 ];
 openModal("Configurar proveedor de rutas","Introduce un endpoint de confianza compatible con OSRM Route API. Usa HTTPS en producción. No introduzcas claves privadas ni tokens en esta URL.",fields,{baseUrl:current.baseUrl||"",profile:current.profile||"driving",maxExistingOrderDelaySeconds:current.maxExistingOrderDelaySeconds??300},f=>{
  let url;try{url=new URL(f.baseUrl)}catch{return "Escribe una URL válida."}
  if(!["https:","http:"].includes(url.protocol))return "El endpoint debe usar HTTP o HTTPS.";
  if(url.username||url.password)return "No incluyas usuario ni contraseña en la URL.";
  if(!Number.isFinite(Number(f.maxExistingOrderDelaySeconds))||Number(f.maxExistingOrderDelaySeconds)<0)return "El límite de demora debe ser cero o mayor.";
  try{createOsrmRouteProvider({baseUrl:f.baseUrl,profile:f.profile,fetchImpl:()=>Promise.reject(new Error("validación local"))})}catch(e){return e.message}
  update(s=>{s.meta=s.meta||{};s.meta.routeProvider={baseUrl:f.baseUrl.replace(/\/$/,""),profile:f.profile,maxExistingOrderDelaySeconds:Number(f.maxExistingOrderDelaySeconds),configuredAt:new Date().toISOString()};addActivity(s,"Proveedor de rutas configurado",`${f.profile} · ${f.baseUrl}`)});
  return "";
 });
}
function assignOrder(id){
 const o=db().orders.find(x=>x.id===id);if(!o)return;
 const opts=availableRiders(db()).map(r=>({value:r.id,label:`${r.name} · ${r.id}`}));if(!opts.length){toast("No hay repartidores activos y disponibles con vehículo disponible.");return}
 openModal(`Asignar ${id}`,"Se consideran repartidores activos con menos de dos pedidos activos y vehículo operativo.",[{name:"riderId",label:"Repartidor",required:true,full:true,options:opts}],{},f=>{update(s=>{const order=s.orders.find(x=>x.id===id);const rider=s.riders.find(x=>x.id===f.riderId);if(!order||!rider||rider.status!=="available")return;order.riderId=rider.id;order.riderResponse="pending";if(order.status==="ready")order.status="assigned";rider.status="busy";if(rider.vehicleId){const v=s.vehicles.find(x=>x.id===rider.vehicleId);if(v)v.status="busy"}addActivity(s,`Repartidor ${rider.id} asignado`,`${rider.name} · pedido ${id}`);notificationForAssignment(s,order,rider,`manual-assignment:${id}:${Date.now()}`);queueSyncEvent(s,"order.assigned",id,"operator","local-operator",{orderId:id,riderId:rider.id,status:order.status})});return ""});
}
function reassignAfterRiderRejection(id){
 const current=db().orders.find(o=>o.id===id);
 if(!current||current.status!=="assigned"||!current.riderId){toast("El pedido no tiene una asignación activa para rechazar.");return}
 const oldRider=db().riders.find(r=>r.id===current.riderId);
 if(!confirm(`¿Registrar que ${oldRider?.name||"el repartidor"} rechazó ${id} y buscar otro repartidor automáticamente?`))return;
 let result;
 update(s=>{result=reassignRejectedOrder(s,id);notificationForRejection(s,id,oldRider?.id||"desconocido",result);queueSyncEvent(s,"rider.assignment.rejected",id,"operator",oldRider?.id||"desconocido",{orderId:id,riderId:oldRider?.id||null,response:"rejected",reassigned:!!result?.assigned,newRiderId:result?.riderId||null})});
 render();
 toast(result?.reason||"No se pudo completar la reasignación.");
}

function advanceOrder(id){
 const o=db().orders.find(x=>x.id===id);if(!o)return;const options=nextStatuses(o.status);if(!options.length)return;
 openModal(`Cambiar estado · ${id}`,"Selecciona el siguiente estado permitido.",[{name:"status",label:"Nuevo estado",required:true,full:true,options:options}],{},f=>{if(!canTransition(o.status,f.status))return "Transición no permitida.";update(s=>{const order=s.orders.find(x=>x.id===id);const old=order.status;order.status=f.status;if(f.status==="delivered"||f.status==="cancelled"){const rider=s.riders.find(r=>r.id===order.riderId);if(rider){rider.status="available";if(rider.vehicleId){const v=s.vehicles.find(x=>x.id===rider.vehicleId);if(v&&v.status==="busy")v.status="available"}}}addActivity(s,`Pedido ${id}: ${statuses[old]} → ${statuses[f.status]}`,`Cambio registrado localmente.`);notificationForOrderStatus(s,order,old,f.status,`status:${id}:${Date.now()}`);queueSyncEvent(s,"order.status.changed",id,"operator","local-operator",{orderId:id,from:old,to:f.status,riderId:order.riderId||null})});return ""});
}
function acceptRiderAssignment(id){
 const order=db().orders.find(o=>o.id===id);
 if(!order||order.status!=="assigned"||order.riderId!==selectedRiderId){toast("La asignación ya no está disponible para este perfil.");return}
 if(order.riderResponse==="accepted"){toast("Este pedido ya fue aceptado.");return}
 update(s=>{const o=s.orders.find(x=>x.id===id);if(!o||o.status!=="assigned"||o.riderId!==selectedRiderId)return;o.riderResponse="accepted";const plan=s.dispatchPlans?.find(p=>p.orderId===id&&p.status==="offered");if(plan){plan.status="accepted";plan.updatedAt=new Date().toISOString();const c=plan.candidates.find(x=>x.status==="offered");if(c)c.status="accepted";plan.candidates.filter(x=>x.status==="queued").forEach(x=>x.status="skipped")}addActivity(s,"Asignación aceptada por repartidor",`${selectedRiderId} aceptó ${id}.`);notificationForRiderResponse(s,o,selectedRiderId,"accepted");queueSyncEvent(s,"rider.assignment.accepted",id,"rider",selectedRiderId,{orderId:id,riderId:selectedRiderId,response:"accepted"})});
 render();toast("Pedido aceptado. El operador recibió un aviso local.");
}
function rejectFromRiderInbox(id){
 const order=db().orders.find(o=>o.id===id);
 if(!order||order.status!=="assigned"||order.riderId!==selectedRiderId){toast("La asignación ya no está disponible para este perfil.");return}
 if(!confirm(`¿Rechazar la asignación ${id}? El pedido del cliente seguirá activo y se buscará otro repartidor.`))return;
 let result;const oldRider=selectedRiderId;
 update(s=>{const plan=s.dispatchPlans?.find(p=>p.orderId===id&&p.status==="offered");if(plan){const c=plan.candidates.find(x=>x.status==="offered");if(c)c.status="rejected";const order=s.orders.find(o=>o.id===id);const old=s.riders.find(r=>r.id===oldRider);if(old&&!s.orders.some(o=>o.id!==id&&o.riderId===old.id&&! ["delivered","cancelled"].includes(o.status))){old.status="available";if(old.vehicleId){const v=s.vehicles.find(x=>x.id===old.vehicleId);if(v&&v.status==="busy")v.status="available"}}if(order)order.riderId="";result={reason:"Rechazo registrado; avanzando la secuencia verificada."};}else{result=reassignRejectedOrder(s,id)}notificationForRejection(s,id,oldRider,result);queueSyncEvent(s,"rider.assignment.rejected",id,"rider",oldRider,{orderId:id,riderId:oldRider,response:"rejected",reassigned:!!result?.assigned,newRiderId:result?.riderId||null})});const plan=db().dispatchPlans?.find(p=>p.orderId===id&&p.status==="offered");if(plan){advanceLocalOffer(plan.id,true);return;}
 render();toast(result?.reason||"Se procesó el rechazo.");
}

async function monitorRemoteOrder(planId){
 const plan=db().dispatchPlans?.find(p=>p.id===planId),cfg=db().meta?.supabasePublicConfig;
 if(!plan?.remoteOrderId||!cfg?.url||!cfg?.anonKey||!sessionAccessToken){toast('Se requiere una secuencia publicada y una sesión autenticada de operador.');return}
 try{const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:sessionAccessToken});await adapter.verifySession();const result=await adapter.monitorOrderOffers(plan.remoteOrderId);remoteDispatchMonitor[planId]=result;const latest=result.offers?.[0];update(st=>{const saved=st.dispatchPlans?.find(x=>x.id===planId);if(saved){saved.remoteStatus=result.order?.status||'unknown';saved.remoteLastCheckedAt=result.fetchedAt;saved.remoteOffersSnapshot=(result.offers||[]).map(o=>({offerId:o.offer_id,riderId:o.rider_id,status:o.status,expiresAt:o.expires_at}));}addActivity(st,'Estado remoto consultado',`${plan.remoteOrderId}: ${result.order?.status||'sin estado'} · ${result.offers?.length||0} ofertas consultadas.`)});render();toast(`Estado remoto actualizado${latest?`: última oferta ${latest.status}`:''}.`)}catch(error){toast(`No se pudo consultar el estado remoto: ${error.message||error}`)}
}

async function loadRemoteRiderInbox(){
 const cfg=db().meta?.supabasePublicConfig;
 if(!cfg?.url||!cfg?.anonKey||!sessionAccessToken){toast("Configura Supabase e inicia sesión primero.");return}
 try{const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:sessionAccessToken});await adapter.verifySession();const result=await adapter.listMyPendingOffers();remoteRiderOffers=Array.isArray(result?.offers)?result.offers:[];render();toast(`Bandeja remota actualizada: ${remoteRiderOffers.length} ofertas.`)}catch(error){toast(`No se pudo consultar la bandeja: ${error.message||error}`)}
}
async function respondRemoteOffer(offerId,response){
 const cfg=db().meta?.supabasePublicConfig;
 if(!cfg?.url||!cfg?.anonKey||!sessionAccessToken){toast("No hay sesión autenticada disponible.");return}
 if(response==="reject"&&!confirm("¿Rechazar esta oferta? El pedido del cliente seguirá activo y el servidor buscará al siguiente candidato revisado."))return;
 try{const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:sessionAccessToken});await adapter.verifySession();const result=await adapter.respondToOffer({offerId,response,reason:response==="reject"?"Rechazo desde bandeja remota del repartidor":""});remoteRiderOffers=remoteRiderOffers.filter(o=>o.offer_id!==offerId);render();toast(response==="accept"?"Oferta aceptada en el servidor.":"Rechazo registrado en el servidor; el pedido del cliente permanece activo.");return result}catch(error){toast(`El servidor no confirmó la respuesta: ${error.message||error}`)}
}

function handleAction(a){
 const id=a.dataset.id;
 switch(a.dataset.action){
 case "new-order":newOrder();break;
 case "edit-order":newOrder(db().orders.find(o=>o.id===id));break;
 case "advance-order":advanceOrder(id);break;
 case "assign-order":assignOrder(id);break;
 case "rider-reject":reassignAfterRiderRejection(id);break;
 case "rider-accept":acceptRiderAssignment(id);break;
 case "rider-inbox-reject":rejectFromRiderInbox(id);break;
 case "load-remote-rider-inbox":loadRemoteRiderInbox();break;
 case "monitor-remote-order":monitorRemoteOrder(id);break;
 case "respond-remote-offer":respondRemoteOffer(id,a.dataset.response);break;
 case "route-config":configureRouteProvider();break;
 case "supabase-config":configureSupabase();break;
 case "supabase-sync":connectAndSync();break;
 case "supabase-clear-session":stopAdminAutoRefresh();sessionAccessToken="";adminSessionUser=null;remoteRiderApplications=[];remoteOpsSnapshot=null;render();toast("Token eliminado de la memoria de esta página.");break;
 case "prepare-sequence":prepareCandidateSequence(id);break;
 case "publish-remote-sequence":publishRemoteSequence(id);break;
 case "advance-local-offer":advanceLocalOffer(id);break;
 case "export-sync":{const blob=new Blob([JSON.stringify(exportSyncBatch(db()),null,2)],{type:"application/json"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=`delivery-sync-batch-${new Date().toISOString().slice(0,10)}.json`;link.click();URL.revokeObjectURL(url);toast("Lote de eventos pendiente exportado.");break}
 case "mark-notifications-read":update(s=>markAllNotificationsRead(s));render();toast("Notificaciones marcadas como leídas.");break;
 case "evaluate-group":evaluateGrouping(a.dataset.a,a.dataset.b,a.dataset.rider);break;
 case "approve-group":approveGrouping(a.dataset.a,a.dataset.b,a.dataset.rider);break;
 case "route-test":testRouteProvider();break;
 case "remote-rider-register":registerRiderOnline();break;
 case "admin-login":adminLogin();break;
 case "admin-refresh":refreshAdminRiders();break;
 case "admin-integrations-refresh":remoteIntegrationSnapshot=null;refreshAdminIntegrations();break;
 case "integrated-merchant-new":newIntegratedMerchant();break;
 case "integrated-branch-new":newIntegratedBranch(a.dataset.merchant);break;
 case "integrated-approve":approveIntegratedInstallation(a.dataset.merchant,a.dataset.installation);break;
 case "integrated-credential":issueIntegratedCredential(a.dataset.installation);break;
 case "admin-logout":stopAdminAutoRefresh();clearAdminSession();adminSessionUser=null;remoteRiderApplications=[];remoteOpsSnapshot=null;render();toast("Sesión administrativa cerrada en esta página.");break;
 case "review-rider":decideAdminRider(id,a.dataset.decision);break;
 case "admin-rider-status":requestAdminRiderStatus(id,a.dataset.status);break;
 case "admin-start-dispatch":startAdminDispatch(id);break;
 case "admin-monitor-dispatch":monitorAdminDispatch(id);break;
 case "new-rider":editRider();break;
 case "edit-rider":editRider(db().riders.find(r=>r.id===id));break;
 case "toggle-rider":update(s=>{const r=s.riders.find(x=>x.id===id);r.active=!r.active;if(!r.active)r.status="offline";addActivity(s,`Repartidor ${id} ${r.active?"activado":"suspendido"}`,r.name)});render();toast("Estado del repartidor actualizado.");break;
 case "rider-status":{const r=db().riders.find(x=>x.id===id);if(!r)return;const opts=[{value:"available",label:"Disponible"},{value:"offline",label:"Desconectado"},{value:"busy",label:"Ocupado"}];openModal("Disponibilidad del repartidor",r.name,[{name:"status",label:"Estado",options:opts}],{status:r.status},f=>{if(f.status==="available"&&!r.active)return "El perfil está suspendido.";if(f.status==="available"&&r.vehicleId&&!db().vehicles.some(v=>v.id===r.vehicleId&&v.status==="available"))return "El vehículo asignado no está disponible.";update(s=>{const x=s.riders.find(y=>y.id===id);x.status=f.status;addActivity(s,`Disponibilidad de ${id} actualizada`,f.status)});return ""});break}
 case "new-merchant":editMerchant();break;
 case "edit-merchant":editMerchant(db().merchants.find(m=>m.id===id));break;
 case "new-vehicle":editVehicle();break;
 case "edit-vehicle":editVehicle(db().vehicles.find(v=>v.id===id));break;
 case "export":{const blob=new Blob([exportData()],{type:"application/json"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=`delivery-master-respaldo-${new Date().toISOString().slice(0,10)}.json`;link.click();URL.revokeObjectURL(url);toast("Respaldo preparado.");break}
 case "import":{const input=document.querySelector("#importFile"),file=input?.files?.[0];if(!file){toast("Selecciona primero un archivo JSON.");break}const reader=new FileReader();reader.onload=()=>{try{importData(JSON.parse(reader.result));render();toast("Respaldo importado correctamente.")}catch(e){toast(e.message||"No se pudo importar el archivo.")}};reader.readAsText(file);break}
 case "reset":if(confirm("Esto reemplazará los registros actuales por los datos de demostración. ¿Continuar?")){resetDemo();render();toast("Datos de demostración restaurados.")}break;
 }
}
document.querySelector("#nav").addEventListener("click",e=>{const b=e.target.closest("[data-view]");if(b){currentView=b.dataset.view;render()}});
document.querySelector("#menuBtn").addEventListener("click",()=>document.querySelector("#sidebar").classList.toggle("open"));
app.addEventListener("click",e=>{const b=e.target.closest("[data-action]");if(b)handleAction(b)});
app.addEventListener("input",e=>{if(e.target.id==="orderSearch"||e.target.id==="orderFilter")filterOrders()});
app.addEventListener("change",e=>{if(e.target.id==="orderSearch"||e.target.id==="orderFilter")filterOrders();if(e.target.id==="riderProfile"){selectedRiderId=e.target.value;render()}if(e.target.id==="riderApplicationFilter"){riderApplicationFilter=e.target.value;refreshAdminRiders()}});
function filterOrders(){const q=(document.querySelector("#orderSearch")?.value||"").toLowerCase(),f=document.querySelector("#orderFilter")?.value||"";const rows=db().orders.filter(o=>{const m=db().merchants.find(x=>x.id===o.merchantId)?.name||"";return(!f||o.status===f)&&[o.id,o.customer,m,o.destination].some(x=>String(x).toLowerCase().includes(q))});const list=document.querySelector("#orderList");if(list)list.innerHTML=orderCards(rows)}
render();
restoreAdminSession();
