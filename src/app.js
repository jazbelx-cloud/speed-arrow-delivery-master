import {load,db,update,exportData,importData,resetDemo} from "./store.js";
import {statuses,canTransition,nextStatuses,nextId,addActivity,riderForOrder,availableRiders,reassignRejectedOrder,validateOrder} from "./domain.js";
import {recommendDispatch} from "./smart-dispatch.js";
import {createOsrmRouteProvider} from "./route-adapter.js";
import {runRouteDiagnostic} from "./route-diagnostics.js";
import {evaluateLiveGrouping} from "./live-grouping.js";
import {markAllNotificationsRead,unreadNotificationCount,notificationForAssignment,notificationForRejection,notificationForOrderStatus,notificationForRiderResponse} from "./notifications.js";
import {enqueueSyncEvent,pendingSyncEvents,exportSyncBatch,acknowledgeSyncEvents,recordSyncFailure} from "./sync-outbox.js";
import {normalizeSupabaseConfig,createDeliverySupabaseAdapter} from "./supabase-client.js?v=20261130-adapter-fix-1";
import {mountAdminMap} from "./live-map.js?v=20261219-admin-map-destination-fix-1";
load();
const app=document.querySelector("#app"),pageTitle=document.querySelector("#pageTitle"),modalRoot=document.querySelector("#modalRoot"),toastEl=document.querySelector("#toast");
let currentView="overview",toastTimer,adminMapLastRefresh=0,adminMapLoading=null,adminRefreshTimer=null,adminSessionRefreshTimer=null,adminRefreshToken="",adminSessionExpiresAt=0,adminRenewPromise=null,adminRestorePromise=null,selectedRiderId="",sessionAccessToken="",remoteRiderOffers=[],remoteDispatchMonitor={},remoteRiderApplications=[],remoteOpsSnapshot=null,remoteIntegrationSnapshot=null,remoteReferralSnapshot=null,remoteReferralEvents=null,remoteSettlementSnapshot=null,remoteSupportSnapshot=null,remoteAdminNotifications=[],selectedSupportFilter="all",selectedReferralId="",referralFilter="all",riderApplicationFilter="all",adminSessionUser=null,modalCompletionToast="Cambios guardados en este dispositivo.";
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
function updateAdminAccessButton(){
 const button=document.querySelector("#adminAccessBtn");if(!button)return;
 const cfg=db().meta?.supabasePublicConfig;
 if(sessionAccessToken&&adminSessionUser){button.textContent="Sesión activa · Cerrar";button.title="Cerrar la sesión administrativa actual";button.dataset.state="active";}
 else if(cfg?.url&&cfg?.anonKey){button.textContent="Iniciar sesión";button.title="Abrir acceso administrativo";button.dataset.state="ready";}
 else{button.textContent="Configurar acceso";button.title="Configurar la conexión Supabase en este dispositivo";button.dataset.state="setup";}
}
function render(){
 const d=db();document.querySelector("#orderCount").textContent=d.orders.filter(o=>!["delivered","cancelled"].includes(o.status)).length;const n=document.querySelector("#notificationCount");if(n)n.textContent=unreadNotificationCount(d)+remoteAdminNotifications.filter(x=>!x.read_at).length;
 const titles={overview:"Resumen operativo",orders:"Pedidos",dispatch:"Despacho",riders:"Repartidores",merchants:"Comercios",integrations:"Negocios e integraciones",vehicles:"Vehículos",activity:"Actividad",notifications:"Notificaciones",referrals:"Programa de referidos",settlements:"Liquidaciones",support:"Centro de soporte",riderInbox:"App del repartidor · demostración",sync:"Sincronización",settings:"Datos y respaldo"};
 pageTitle.textContent=titles[currentView];document.querySelectorAll("#nav button").forEach(b=>b.classList.toggle("active",b.dataset.view===currentView));
 const views={overview:overview,orders:orders,dispatch:dispatch,riders:riders,merchants:merchants,integrations:integrationsView,vehicles:vehicles,activity:activity,notifications:notifications,referrals:referralsView,settlements:settlementsView,support:supportView,riderInbox:riderInbox,sync:syncView,settings:settings};
 app.innerHTML=(views[currentView]||overview)();updateAdminAccessButton();document.querySelector("#sidebar").classList.remove("open");if(currentView==="overview"&&sessionAccessToken&&adminSessionUser)refreshAdminLiveMap();if(currentView==="dispatch"&&sessionAccessToken&&adminSessionUser&&!remoteOpsSnapshot)refreshAdminRiders({silent:true});if(currentView==="integrations"&&sessionAccessToken&&adminSessionUser&&!remoteIntegrationSnapshot)refreshAdminIntegrations({silent:true});if(currentView==="referrals"&&sessionAccessToken&&adminSessionUser&&!remoteReferralSnapshot)refreshAdminReferrals({silent:true});if(currentView==="settlements"&&sessionAccessToken&&adminSessionUser&&!remoteSettlementSnapshot)refreshAdminSettlements({silent:true});if(currentView==="support"&&sessionAccessToken&&adminSessionUser&&!remoteSupportSnapshot)refreshAdminSupport({silent:true});
}

async function refreshAdminNotifications(options={}) {
 if(!sessionAccessToken||!adminSessionUser)return;
 try {
  const cfg=db().meta?.supabasePublicConfig;
  const response=await fetch(cfg.url+"/rest/v1/rpc/admin_list_delivery_notifications",{
   method:"POST",headers:{apikey:cfg.anonKey,Authorization:"Bearer "+sessionAccessToken,"Content-Type":"application/json"},
   body:JSON.stringify({p_limit:60}),cache:"no-store"
  });
  const rows=await response.json().catch(()=>[]);
  if(!response.ok)throw new Error(rows?.message||rows?.hint||"No se pudieron consultar las notificaciones.");
  remoteAdminNotifications=Array.isArray(rows)?rows:[];
  const badge=document.querySelector("#notificationCount");if(badge)badge.textContent=unreadNotificationCount(db())+remoteAdminNotifications.filter(x=>!x.read_at).length;if(currentView==="notifications")render();
 } catch(error){if(!options.silent)toast("No se pudieron actualizar las notificaciones: "+(error.message||error));}
}
async function enableAdminPush(){
 try{
  if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window))throw new Error("Este navegador no admite notificaciones push.");
  const cfg=db().meta?.supabasePublicConfig;
  const keyResponse=await fetch(cfg.url+"/rest/v1/rpc/admin_get_delivery_vapid_public_key",{method:"POST",headers:{apikey:cfg.anonKey,Authorization:"Bearer "+sessionAccessToken,"Content-Type":"application/json"},body:"{}",cache:"no-store"});
  const vapidPublicKey=await keyResponse.json();
  if(!keyResponse.ok||!vapidPublicKey)throw new Error("No se pudo obtener la configuración segura de notificaciones.");
  const permission=await Notification.requestPermission();
  if(permission!=="granted")throw new Error("Permiso de notificaciones no concedido.");
  const registration=await navigator.serviceWorker.register("./service-worker.js");
  await navigator.serviceWorker.ready;
  const decode=value=>{const padded=value+"=".repeat((4-value.length%4)%4);return Uint8Array.from(atob(padded.replace(/-/g,"+").replace(/_/g,"/")),ch=>ch.charCodeAt(0));};
  let subscription=await registration.pushManager.getSubscription();
  if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decode(vapidPublicKey)});
  const response=await fetch(cfg.url+"/functions/v1/delivery-push-subscription",{method:"POST",headers:{apikey:cfg.anonKey,Authorization:"Bearer "+sessionAccessToken,"Content-Type":"application/json"},body:JSON.stringify({action:"save",subscription:subscription.toJSON(),userAgent:navigator.userAgent})});
  const result=await response.json().catch(()=>({}));
  if(!response.ok||!result.ok)throw new Error(result.error||"No se pudo registrar este dispositivo.");
  toast("Notificaciones administrativas activadas en este dispositivo.");
 }catch(error){toast("No se pudieron activar las notificaciones: "+(error.message||error));}
}
async function markAdminNotificationRead(id){
 try{
  const cfg=db().meta?.supabasePublicConfig;
  const response=await fetch(cfg.url+"/rest/v1/rpc/admin_mark_delivery_notification_read",{
   method:"POST",headers:{apikey:cfg.anonKey,Authorization:"Bearer "+sessionAccessToken,"Content-Type":"application/json"},
   body:JSON.stringify({p_notification_id:id}),cache:"no-store"
  });
  if(!response.ok)throw new Error("No se pudo marcar como atendida.");
  await refreshAdminNotifications({silent:true});
 }catch(error){toast(error.message||"Error al actualizar el aviso.");}
}
async function refreshAdminIntegrations(options={}){
 try{
  if(!sessionAccessToken||!adminSessionUser)throw new Error("Inicia sesión como administrador para consultar las integraciones.");
  const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});
  await adapter.verifySession();
  const result=await adapter.loadMerchantIntegrations();
  const merchants=Array.isArray(result?.merchants)?result.merchants:[];remoteIntegrationSnapshot={data:merchants.flatMap(m=>(m.locations||[]).flatMap(l=>(l.installations||[]).map(ins=>({...m,branch_id:l.id,branch_name:l.name,branch_status:l.status,address:l.address,installation_id:ins.id,app_code:ins.app_code,app_name:ins.app_name,installation_name:ins.installation_name,environment:ins.environment,installation_status:ins.status,credentials:ins.credentials||[],devices:ins.devices||[]})))),merchants,apps:result?.apps||[],fetchedAt:result?.fetched_at||new Date().toISOString()};
  if(currentView==="integrations")render();
  if(!options.silent)toast("Integraciones actualizadas desde Supabase.");
 }catch(error){
  remoteIntegrationSnapshot={data:[],error:String(error?.message||error),fetchedAt:new Date().toISOString()};
  if(currentView==="integrations")render();
  if(!options.silent)toast("No se pudieron consultar las integraciones: "+(error?.message||error));
 }
}
async function refreshAdminReferrals(options={}) {
 try {
  if(!sessionAccessToken||!adminSessionUser) throw new Error("Inicia sesión como administrador.");
  const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});
  await adapter.verifySession();
  remoteReferralSnapshot=await adapter.adminListRiderReferrals();
  remoteReferralSnapshot.fetchedAt=new Date().toISOString();
  if(currentView==="referrals")render();
  if(!options.silent)toast("Referidos actualizados.");
 } catch(error) {
  remoteReferralSnapshot={success:false,referrals:[],error:String(error.message||error)};
  if(currentView==="referrals")render();
  if(!options.silent)toast("No se pudieron consultar los referidos: "+(error.message||error));
 }
}
async function refreshAdminSettlements(options={}){
 try{
  if(!sessionAccessToken||!adminSessionUser)throw new Error("Inicia sesión como administrador.");
  const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});
  await adapter.verifySession();
  remoteSettlementSnapshot=await adapter.adminRiderSettlementPreview();
  remoteSettlementSnapshot.queue=await adapter.adminRiderCompensationQueue();
  remoteSettlementSnapshot.fetchedAt=new Date().toISOString();
  if(currentView==="settlements")render();
  if(!options.silent)toast("Corte de liquidaciones actualizado.");
 }catch(error){
  remoteSettlementSnapshot={success:false,riders:[],summary:{},error:String(error.message||error)};
  if(currentView==="settlements")render();
  if(!options.silent)toast("No se pudo consultar el corte: "+(error.message||error));
 }
}
async function refreshAdminSupport(options={}) {
 try {
  if(!sessionAccessToken||!adminSessionUser)throw new Error("Inicia sesión como administrador para consultar incidencias.");
  const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});
  await adapter.verifySession();
  remoteSupportSnapshot=await adapter.adminListRiderSupportTickets(selectedSupportFilter);
  remoteSupportSnapshot.fetchedAt=new Date().toISOString();
  if(currentView==="support")render();
  if(!options.silent)toast("Bandeja de soporte actualizada.");
 } catch(error) {
  remoteSupportSnapshot={success:false,tickets:[],error:String(error.message||error)};
  if(currentView==="support")render();
  if(!options.silent)toast("No se pudo consultar soporte: "+(error.message||error));
 }
}
function supportView(){
 if(!sessionAccessToken||!adminSessionUser)return '<div class="panel"><h3>Centro de soporte</h3><p class="muted">Inicia sesión como administrador o personal de soporte.</p><button class="btn" data-action="admin-login">Iniciar sesión administrativa</button></div>';
 const snap=remoteSupportSnapshot||{},tickets=snap.tickets||[];
 const counts={open:tickets.filter(t=>t.status==="open").length,in_progress:tickets.filter(t=>t.status==="in_progress").length,waiting_rider:tickets.filter(t=>t.status==="waiting_rider").length};
 const cards=tickets.map(t=>'<article class="panel"><div class="record-head"><div><h3>#'+esc(t.ticket_number)+' · '+esc(t.subject)+'</h3><p class="muted">'+esc(t.rider_name||"Repartidor")+' · '+esc(t.rider_phone||"Sin teléfono")+' · '+esc(t.category)+' · '+new Date(t.created_at).toLocaleString("es-MX")+'</p></div>'+pill(({open:"Abierto",in_progress:"En atención",waiting_rider:"Espera repartidor",resolved:"Resuelto",closed:"Cerrado"})[t.status]||t.status,t.status==="resolved"||t.status==="closed"?"green":"amber")+'</div>'+(t.order_code?'<p><b>Entrega vinculada:</b> '+esc(t.order_code)+'</p>':"")+'<p>'+esc(t.description)+'</p><div class="activity-list">'+(t.messages||[]).map(m=>'<div class="activity-item"><b>'+(m.sender_role==="support"?"Operaciones":"Repartidor")+'</b><p>'+esc(m.message)+'</p><small>'+new Date(m.created_at).toLocaleString("es-MX")+'</small></div>').join("")+'</div><form class="admin-support-update" data-ticket="'+esc(t.id)+'"><div class="form-grid"><label>Estado<select name="status" class="field"><option value="open" '+(t.status==="open"?"selected":"")+'>Abierto</option><option value="in_progress" '+(t.status==="in_progress"?"selected":"")+'>En atención</option><option value="waiting_rider" '+(t.status==="waiting_rider"?"selected":"")+'>Esperando repartidor</option><option value="resolved" '+(t.status==="resolved"?"selected":"")+'>Resuelto</option><option value="closed" '+(t.status==="closed"?"selected":"")+'>Cerrado</option></select></label><label>Prioridad<select name="priority" class="field"><option value="low" '+(t.priority==="low"?"selected":"")+'>Baja</option><option value="normal" '+(t.priority==="normal"?"selected":"")+'>Normal</option><option value="high" '+(t.priority==="high"?"selected":"")+'>Alta</option><option value="urgent" '+(t.priority==="urgent"?"selected":"")+'>Urgente</option></select></label></div><label>Respuesta al repartidor<textarea class="field" name="message" maxlength="5000" placeholder="Escribe una respuesta o deja vacío para solo actualizar estado…"></textarea></label><button class="btn" type="submit">Guardar seguimiento</button></form></article>').join("");
 return '<div class="panel"><div class="record-head"><div><h3>Incidencias de repartidores</h3><p class="muted">Gestiona reportes, prioridad, estado y comunicación con el repartidor.</p></div><button class="btn secondary small" data-action="admin-support-refresh">Actualizar</button></div>'+(snap.error?'<div class="notice warning">'+esc(snap.error)+'</div>':"")+'<div class="stats"><div class="stat"><small>Abiertos</small><strong>'+counts.open+'</strong></div><div class="stat"><small>En atención</small><strong>'+counts.in_progress+'</strong></div><div class="stat"><small>Esperando respuesta</small><strong>'+counts.waiting_rider+'</strong></div><div class="stat"><small>Total consultado</small><strong>'+tickets.length+'</strong></div></div><label>Filtrar reportes<select id="supportStatusFilter" class="field"><option value="all" '+(selectedSupportFilter==="all"?"selected":"")+'>Todos</option><option value="open" '+(selectedSupportFilter==="open"?"selected":"")+'>Abiertos</option><option value="in_progress" '+(selectedSupportFilter==="in_progress"?"selected":"")+'>En atención</option><option value="waiting_rider" '+(selectedSupportFilter==="waiting_rider"?"selected":"")+'>Esperando repartidor</option><option value="resolved" '+(selectedSupportFilter==="resolved"?"selected":"")+'>Resueltos</option><option value="closed" '+(selectedSupportFilter==="closed"?"selected":"")+'>Cerrados</option></select></label></div>'+(cards||'<div class="panel"><div class="empty">No hay reportes en este filtro.</div></div>');
}
function settlementsView(){
 if(!sessionAccessToken||!adminSessionUser)return '<div class="panel"><h3>Liquidaciones</h3><p class="muted">Inicia sesión como administrador para consultar el corte.</p><button class="btn" data-action="admin-login">Iniciar sesión administrativa</button></div>';
 const snap=remoteSettlementSnapshot||{},s=snap.summary||{},items=snap.riders||[],accruals=snap.queue?.accruals||[];
 const rows=items.map(x=>row([esc(x.rider_name||"—"),String(x.delivery_count||0),money(x.approved_delivery_mxn),money(x.approved_market_bonus_mxn),money(x.referrals_approved_mxn),money(x.approved_to_settle_mxn),Number(x.referrals_review_count||0)>0?'<span class="muted">'+x.referrals_review_count+' por revisar · '+money(x.referrals_review_mxn)+'</span>':"—"]));
 const statusLabel={pending_review:"Por revisar",approved:"Aprobado · pendiente de liquidación",void:"Anulado"};
 const accrualRows=accruals.map(x=>{
  const state=x.settlement_status==="paid"?"Pagado":x.settlement_status==="pending_confirmation"?"Pendiente de confirmación de pago":statusLabel[x.status]||x.status;
  const action=x.settlement_id?esc(x.payment_reference||"Pago registrado")+(x.paid_at?" · "+new Date(x.paid_at).toLocaleDateString("es-MX"):""):x.status==="pending_review"?'<button class="btn small" data-action="review-delivery-accrual" data-id="'+esc(x.accrual_id)+'" data-decision="approve">Aprobar</button> <button class="btn secondary small" data-action="review-delivery-accrual" data-id="'+esc(x.accrual_id)+'" data-decision="void">Anular</button>':x.status==="approved"?'<button class="btn small" data-action="pay-delivery-accrual" data-id="'+esc(x.accrual_id)+'" data-rider="'+esc(x.rider_id)+'">Registrar pago</button>':"—";
  return row([esc(x.rider_name||"—"),esc(x.order_code||x.order_id||"—"),esc(x.vertical||"—"),Number(x.distance_km||0).toFixed(2)+" km",money(Number(x.base_pay_cents||0)),money(Number(x.platform_share_cents||0)),money(Number(x.market_bonus_cents||0)),money(Number(x.total_pay_cents||0)),pill(state,x.settlement_id?"green":x.status==="approved"?"amber":""),action]);
 });
 return '<div class="panel"><div class="record-head"><div><h3>Corte y liquidaciones de repartidores</h3><p class="muted">Revisa cada devengo, aprueba importes y registra el pago real con referencia verificable.</p></div><button class="btn secondary small" data-action="admin-settlements-refresh">Actualizar corte</button></div>'+(snap.error?'<div class="notice warning">'+esc(snap.error)+'</div>':"")+'<div class="stats"><div class="stat"><small>Entregas aprobadas</small><strong>'+money(s.delivery_approved_mxn)+'</strong></div><div class="stat"><small>Bonos Market aprobados</small><strong>'+money(s.market_bonus_approved_mxn)+'</strong></div><div class="stat"><small>Referidos aprobados</small><strong>'+money(s.referrals_approved_mxn)+'</strong></div><div class="stat"><small>Total aprobado por liquidar</small><strong>'+money(s.approved_to_settle_mxn)+'</strong></div></div><div class="stats"><div class="stat"><small>Entregas por revisar</small><strong>'+money(s.delivery_pending_review_mxn)+'</strong></div><div class="stat"><small>Referidos por revisar</small><strong>'+money(s.referrals_pending_review_mxn)+'</strong></div><div class="stat"><small>Referidos ya pagados</small><strong>'+money(s.referrals_paid_mxn)+'</strong></div><div class="stat"><small>Repartidores en corte</small><strong>'+Number(items.length)+'</strong></div></div><p class="muted">Última consulta: '+(snap.fetchedAt?new Date(snap.fetchedAt).toLocaleString("es-MX"):"—")+'</p><h3>Devengos de entregas</h3>'+table(["Repartidor","Pedido","Vertical","Distancia","Repartidor (90%)","OfertZone (10%)","Bono Market","Total repartidor","Estado","Acción"],accrualRows)+'<h3 style="margin-top:18px">Resumen por repartidor</h3>'+table(["Repartidor","Entregas","Pago entregas","Bono Market","Referidos aprobados","Total aprobado","Pendiente de revisión"],rows)+'<div class="notice warning">Registrar un pago aquí solo deja constancia de una transferencia o entrega de efectivo ya realizada. No envía dinero automáticamente.</div></div>';
}function referralsView(){
 if(!sessionAccessToken||!adminSessionUser)return '<div class="panel"><h3>Programa de referidos</h3><p class="muted">Inicia sesión como administrador para revisar incentivos.</p><button class="btn" data-action="admin-login">Iniciar sesión administrativa</button></div>';
 const snap=remoteReferralSnapshot||{},items=snap.referrals||[],s=snap.summary||{};
 const statusLabel={registered:"Registrado",active:"En progreso",qualified:"Calificado",approved:"Aprobado para pago",paid:"Pagado",rejected:"Rechazado"};
 const filtered=referralFilter==="all"?items:items.filter(x=>x.status===referralFilter);
 const rows=filtered.map(x=>row([esc(x.referrer_name||"—"),esc(x.referred_name||"—"),Number(x.completed_deliveries||0)+" / "+Number(x.target||10),pill(statusLabel[x.status]||x.status,statusClass(x.status)),money(x.reward_mxn),'<button class="btn secondary small" data-action="view-referral-audit" data-id="'+esc(x.referral_id)+'">Historial</button> '+(x.status==="qualified"?'<button class="btn small" data-action="review-referral" data-id="'+esc(x.referral_id)+'" data-decision="approve">Aprobar</button> <button class="btn secondary small" data-action="review-referral" data-id="'+esc(x.referral_id)+'" data-decision="reject">Rechazar</button>':x.status==="approved"?'<button class="btn small" data-action="pay-referral" data-id="'+esc(x.referral_id)+'">Registrar pago</button>':esc(x.payment_reference||"—"))]));
 const filters=[["all","Todos"],["qualified","Por revisar"],["approved","Aprobados"],["paid","Pagados"],["active","En progreso"],["rejected","Rechazados"]];
 const filterHtml=filters.map(([key,label])=>'<button class="btn '+(referralFilter===key?'':'secondary')+' small" data-action="referral-filter" data-filter="'+key+'">'+label+' ('+(key==="all"?items.length:items.filter(x=>x.status===key).length)+')</button>').join(" ");
 return '<div class="panel"><div class="record-head"><div><h3>Programa de referidos</h3><p class="muted">Incentivo interno de $100 MXN al completar 10 entregas. Revisión administrativa obligatoria.</p></div><button class="btn secondary small" data-action="admin-referrals-refresh">Actualizar</button></div>'+(snap.error?'<div class="notice warning">'+esc(snap.error)+'</div>':"")+'<div class="stats"><div class="stat"><small>Por revisar</small><strong>'+Number(s.qualified||0)+'</strong><small>'+money(s.pending_review_mxn)+' por validar</small></div><div class="stat"><small>Aprobados por pagar</small><strong>'+Number(s.approved||0)+'</strong><small>'+money(s.approved_to_pay_mxn)+' comprometidos</small></div><div class="stat"><small>Pagados</small><strong>'+Number(s.paid||0)+'</strong><small>'+money(s.paid_mxn)+' registrados</small></div><div class="stat"><small>Compromiso potencial</small><strong>'+money(s.potential_liability_mxn)+'</strong><small>Calificados + aprobados</small></div></div><p class="muted">Referidos totales: '+Number(s.total??items.length)+' · Última consulta: '+(snap.fetchedAt?new Date(snap.fetchedAt).toLocaleString("es-MX"):"—")+'</p><div class="actions" style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0">'+filterHtml+'</div>'+table(["Quien invita","Repartidor referido","Entregas","Estado","Incentivo","Acción / referencia"],rows)+referralAuditPanel()+'</div>';
}
function referralAuditPanel(){
 if(!selectedReferralId)return '<div class="notice">Selecciona “Ver historial” en un referido para consultar su trazabilidad.</div>';
 const events=Array.isArray(remoteReferralEvents)?remoteReferralEvents:[];
 const labels={referral_created:"Código aplicado / referido creado",progress_updated:"Progreso actualizado",qualified:"Meta de entregas alcanzada",approved:"Incentivo aprobado",rejected:"Incentivo rechazado",paid:"Pago registrado",status_changed:"Cambio de estado"};
 const rows=events.map(e=>row([new Date(e.created_at).toLocaleString("es-MX"),esc(labels[e.event_type]||e.event_type),esc(e.previous_status||"—")+" → "+esc(e.new_status||"—"),esc(e.notes||"—"),esc(e.payment_reference||"—"),esc(JSON.stringify(e.metadata||{}))]));
 return '<div class="record" style="margin-top:18px"><div class="record-head"><div><h3>Historial de auditoría</h3><p class="muted">Referido: '+esc(selectedReferralId)+' · '+events.length+' eventos</p></div><button class="btn secondary small" data-action="refresh-referral-audit" data-id="'+esc(selectedReferralId)+'">Actualizar historial</button></div>'+(remoteReferralEvents===null?'<p class="muted">Cargando historial…</p>':table(["Fecha","Evento","Estado","Nota","Referencia de pago","Datos"],rows))+'</div>';
}
async function loadReferralAudit(id){
 if(!sessionAccessToken||!adminSessionUser)return;
 selectedReferralId=id;remoteReferralEvents=null;render();
 try{const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.verifySession();remoteReferralEvents=await adapter.adminListRiderReferralEvents(id);if(currentView==="referrals")render();}
 catch(error){remoteReferralEvents=[];if(currentView==="referrals")render();toast("No se pudo cargar la auditoría: "+error.message);}
}
async function reviewReferral(id,decision){
 const note=prompt(decision==="approve"?"Nota de aprobación (opcional):":"Motivo del rechazo (opcional):")||null;
 if(decision==="reject"&&!note?.trim())return toast("Escribe el motivo del rechazo.");
 if(!confirm(decision==="approve"?"¿Aprobar el incentivo de $100 MXN?":"¿Rechazar este incentivo?"))return;
 try{const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.adminReviewRiderReferral(id,decision,note);await refreshAdminReferrals({silent:true});toast(decision==="approve"?"Incentivo aprobado.":"Incentivo rechazado.");}catch(error){toast("No se pudo revisar: "+error.message)}
}
async function payReferral(id){
 const reference=prompt("Referencia del pago (folio o comprobante; obligatorio):");
 if(!reference?.trim())return;
 if(!confirm("Confirma que el incentivo de $100 MXN ya fue pagado fuera del sistema. ¿Registrar el pago?"))return;
 try{const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.adminPayRiderReferral(id,reference.trim());await refreshAdminReferrals({silent:true});toast("Pago registrado en el historial.");}catch(error){toast("No se pudo registrar el pago: "+error.message)}
}
function integrationsView(){
 if(!sessionAccessToken||!adminSessionUser)return `<div class="panel"><h3>Negocios e integraciones</h3><p class="muted">Conecta tu sesión administrativa para consultar el registro oficial de aplicaciones y comercios.</p><button class="btn" data-action="admin-login">Iniciar sesión administrativa</button></div>`;
 const snap=remoteIntegrationSnapshot||{},items=snap.data||[],apps=snap.apps||[];
 const cards=items.map(x=>`<div class="record"><div class="record-head"><div><h3>${esc(x.trade_name||x.legal_name||"Negocio sin nombre")}</h3><p class="muted">${esc(x.branch_name||"Sucursal")} · ${esc(x.app_name||x.app_code||"Aplicación")}</p></div>${pill(x.installation_status||x.status||"—",statusClass(x.installation_status||x.status))}</div>
 <div class="kv"><div>Razón social<b>${esc(x.legal_name||"—")}</b></div><div>Comercio<b>${esc(x.trade_name||"—")}</b></div><div>Estado del negocio<b>${esc(x.status||"—")}</b></div><div>Estado de sucursal<b>${esc(x.branch_status||"—")}</b></div><div>Entorno<b>${esc(x.environment||"—")}</b></div><div>Credenciales<b>${(x.credentials||[]).filter(c=>c.status==="active").length} activas</b></div><div>Dispositivos<b>${(x.devices||[]).length}</b></div><div>Dirección<b>${esc(x.address?.formatted||"No registrada")}</b></div></div>
 <div class="record-actions">${x.installation_status==="pending"?`<button class="btn" data-action="approve-integrated-merchant" data-id="${esc(x.installation_id)}" data-merchant-id="${esc(x.id)}">Aprobar y activar</button>`:x.status==="active"&&x.branch_status==="active"&&(x.app_code==="ofertzone"||!(x.credentials||[]).some(c=>c.status==="active"))?`<button class="btn" data-action="issue-integrated-credential" data-id="${esc(x.installation_id)}" data-merchant-id="${esc(x.id)}" data-name="${esc(x.trade_name||x.legal_name||"Negocio")}" data-app="${esc(x.app_code||"")}">${(x.credentials||[]).some(c=>c.status==="active")?"Emitir credencial adicional":"Emitir credencial API"}</button>`:""}<span class="muted">ID sucursal: ${esc(x.branch_id||"—")}</span></div></div>`).join("");
 return `<div class="panel"><div class="record-head"><div><h3>Negocios e integraciones · Supabase</h3><p class="muted">Registro central, sucursales, instalaciones, dispositivos y credenciales.</p></div><div class="actions"><button class="btn" data-action="new-integrated-merchant">＋ Registrar negocio</button><button class="btn secondary small" data-action="admin-integrations-refresh">Actualizar</button></div></div>
 ${snap.error?`<div class="notice warning">${esc(snap.error)}</div>`:""}
 <div class="stats"><div class="stat"><small>Negocios</small><strong>${(snap.merchants||[]).length}</strong></div><div class="stat"><small>Instalaciones</small><strong>${items.length}</strong></div><div class="stat"><small>Pendientes de aprobación</small><strong>${items.filter(x=>x.installation_status==="pending").length}</strong></div><div class="stat"><small>Aplicaciones</small><strong>${apps.length}</strong></div></div>
 <p class="muted">Última consulta: ${snap.fetchedAt?new Date(snap.fetchedAt).toLocaleString("es-MX"):"—"} · Actualización automática cada 15 s mientras esta sección está abierta.</p>
 <h4>Aplicaciones disponibles</h4>${apps.length?table(["Código","Aplicación","Estado"],apps.map(x=>row([esc(x.app_code),esc(x.display_name),pill(x.status,statusClass(x.status))]))):'<div class="empty">No hay aplicaciones registradas.</div>'}
 <h4>Registro de negocios y sucursales</h4>${cards||'<div class="empty">Todavía no hay instalaciones registradas en Supabase.</div>'}
 <p class="muted">La aprobación activa el negocio, su sucursal y la instalación. La emisión de credenciales API se gestiona como una operación separada y auditada.</p></div>`;
}



async function issueIntegratedCredential(installationId,merchantId,merchantName){
 if(!sessionAccessToken||!adminSessionUser)return toast("La sesión administrativa no está disponible.");
 if(!confirm(`¿Emitir una credencial API ADICIONAL de PRODUCCIÓN para ${merchantName}? Tendrá permisos para cotizar, crear y consultar entregas. La credencial existente no será revocada. La nueva clave completa se mostrará una sola vez.`))return;
 try{
  const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});
  await adapter.verifySession();
  const response=await adapter.manageMerchant({action:"issue_credential",installationId,scopes:["deliveries:quote","deliveries:create","deliveries:read"]});
  const issued=response?.result;
  if(!response?.success||!issued?.api_key||!issued?.credential_id)throw new Error("El servidor no devolvió una credencial válida.");
  remoteIntegrationSnapshot=null;
  modalRoot.innerHTML=`<div class="modal-backdrop"><section class="modal"><h2>Credencial API emitida</h2><p>Esta clave de producción solo se muestra ahora. Cópiala y guárdala en el gestor seguro de secretos del POS. No la compartas por chat ni la publiques.</p><div class="notice"><strong>API Key</strong><code style="display:block;overflow-wrap:anywhere;user-select:all">${esc(issued.api_key)}</code></div><p class="muted">Prefijo: ${esc(issued.key_prefix)} · ID credencial: ${esc(issued.credential_id)}</p><div class="modal-actions"><button type="button" class="btn secondary" id="closeIssuedCredential">Cerrar</button><button type="button" class="btn" id="copyIssuedCredential">Copiar clave</button></div></section></div>`;
  modalRoot.querySelector("#copyIssuedCredential").onclick=async()=>{try{await navigator.clipboard.writeText(issued.api_key);toast("Clave copiada. Guárdala de forma segura.");}catch{toast("No se pudo copiar automáticamente; selecciona y copia la clave manualmente.");}};
  modalRoot.querySelector("#closeIssuedCredential").onclick=()=>{modalRoot.innerHTML="";refreshAdminIntegrations({silent:true});};
  toast("Credencial de producción emitida. Guárdala ahora; no volverá a mostrarse.");
 }catch(error){toast("No se pudo emitir la credencial: "+(error.message||error));}
}
async function approveIntegratedMerchant(installationId,merchantId){
 if(!sessionAccessToken||!adminSessionUser)return toast("La sesión administrativa no está disponible.");
 if(!confirm("¿Aprobar y activar este negocio, su sucursal y la instalación seleccionada?"))return;
 try{const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.verifySession();await adapter.manageMerchant({action:"approve",merchantId,installationId});remoteIntegrationSnapshot=null;await refreshAdminIntegrations({silent:true});toast("Negocio, sucursal e instalación activados. La credencial API aún no se ha emitido.");}
 catch(error){toast("No se pudo aprobar el negocio: "+(error.message||error));}
}
function createIntegratedMerchant(){
 const cfg=db().meta?.supabasePublicConfig;
 if(!sessionAccessToken||!adminSessionUser||!cfg){toast("Inicia sesión y configura Supabase antes de registrar.");return}
 const fields=[
  {name:"appCode",label:"Aplicación",required:true,options:[{value:"rice_box_pos",label:"Rice Box POS"},{value:"ofertzone",label:"OfertZone"}]},
  {name:"legalName",label:"Razón social",required:true},
  {name:"tradeName",label:"Nombre comercial",required:true},
  {name:"branchName",label:"Nombre de sucursal",required:true},
  {name:"installationName",label:"Nombre de instalación",required:true,full:true},
  {name:"externalAccountId",label:"ID externo de cuenta (POS/Market)",required:true,full:true},
  {name:"externalBranchId",label:"ID externo de sucursal",required:true,full:true},
  {name:"address",label:"Dirección completa",required:true,full:true},
  {name:"contactName",label:"Nombre de contacto"},
  {name:"contactPhone",label:"Teléfono de contacto",type:"tel"},
  {name:"environment",label:"Entorno operativo",required:true,options:[{value:"production",label:"Producción"}]}
 ];
 openModal("Registrar negocio para SPEED ARROW","El registro crea el comercio y su primera sucursal en PRODUCCIÓN, en estado pendiente. No activa el servicio ni emite credenciales.",fields,{appCode:"rice_box_pos",environment:"production"},async f=>{
  try{
   const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:sessionAccessToken});
   await adapter.verifySession();
   const result=await adapter.manageMerchant({action:"create_merchant",appCode:f.appCode,externalAccountId:f.externalAccountId,externalBranchId:f.externalBranchId,legalName:f.legalName,tradeName:f.tradeName,branchName:f.branchName,installationName:f.installationName,address:{formatted:f.address.trim(),city:"Ciudad Obregón",state:"Sonora",country:"MX"},contactName:f.contactName,contactPhone:f.contactPhone,environment:f.environment});
   remoteIntegrationSnapshot=null;
   setTimeout(()=>{if(currentView==="integrations")refreshAdminIntegrations({silent:true});refreshAdminNotifications({silent:true})},0);
   modalCompletionToast="Negocio registrado en Supabase como pendiente de aprobación.";
   return "";
  }catch(error){return "No se pudo registrar el negocio: "+(error.message||error)}
 });
}

function remoteOperationsPanel(){
 if(!sessionAccessToken||!adminSessionUser)return `<div class="panel"><h3>Centro operativo · datos reales</h3><p class="muted">Inicia sesión como administrador para consultar los registros reales de Supabase.</p><button class="btn" data-action="admin-login">Conectar panel live</button></div>`;
 const s=remoteOpsSnapshot||{},riders=s.riders||[],orders=s.orders||[],routes=s.routes||[],offers=s.offers||[];
 const activeOrders=orders.filter(o=>!["delivered","cancelled","completed"].includes(o.status));
 const availableRiders=riders.filter(r=>r.operational_available===true);
 const orderRows=orders.slice(0,12).map(o=>row([esc(o.order_code||o.id),pill(o.status||"—",statusClass(o.status)),esc(o.assigned_rider_id||"Sin asignar"),o.requested_at?new Date(o.requested_at).toLocaleString("es-MX"):"—",["pending","scheduled","searching_rider"].includes(o.status)&&!o.assigned_rider_id?`<button class="btn small" data-action="remote-dispatch" data-id="${esc(o.id)}">Asignar repartidor</button>`:"—"]));
 const riderRows=riders.slice(0,6).map(r=>row([esc(r.legal_name||"Sin nombre"),pill(r.onboarding_status||"—",r.onboarding_status==="approved"?"green":"amber"),pill(r.operational_available?"Disponible y conectado":r.availability_status==="available"?"Declarado disponible · sin señal":r.availability_status==="busy"?"Ocupado":"Desconectado",r.operational_available?"green":r.availability_status==="available"?"red":"amber"),r.live_location?.updated_at?new Date(r.live_location.updated_at).toLocaleString("es-MX"):"Sin GPS registrado",esc(r.phone||"—")]));
 const offerRows=offers.slice(0,8).map(o=>row([esc(o.order?.order_code||o.order_id||"—"),pill(o.offer_status||"—",statusClass(o.offer_status)),esc(o.rider_id||"—"),o.offered_at?new Date(o.offered_at).toLocaleString("es-MX"):"—"]));
 return `<div class="panel"><div class="record-head"><div><h3>Centro operativo · datos reales de Supabase</h3><p class="muted">Sesión: ${esc(adminSessionUser.email||adminSessionUser.userId)} · actualización automática cada 15 s</p></div><button class="btn secondary small" data-action="admin-refresh">Actualizar ahora</button></div>${Object.keys(s.unavailable||{}).length?`<p class="notice warning">Consulta parcial: ${esc(Object.entries(s.unavailable).map(([k,v])=>k+": "+v).join(" · "))}. Los indicadores no deben interpretarse como completos.</p>`:""}<div class="stats">${[[ "Pedidos activos",activeOrders.length ],["Repartidores aprobados",riders.filter(r=>r.onboarding_status==="approved").length],["Disponibles",availableRiders.length],["Rutas",routes.length],["Ofertas",offers.length]].map(x=>`<div class="stat"><small>${x[0]}</small><strong>${x[1]}</strong></div>`).join("")}</div><div class="sa-admin-live-map"><div class="record-head"><div><h3>Mapa operativo en vivo</h3><p class="muted">Ubicación GPS reciente de repartidores y puntos de entrega activos.</p></div><span id="saAdminMapCount" class="pill">Cargando mapa…</span></div><div id="saAdminMap" class="sa-admin-map" style="display:block;width:100%;height:420px;min-height:420px;position:relative;overflow:hidden;border-radius:13px;background:#e8eef6"></div></div><div class="grid"><div><h4>Pedidos recientes · servidor</h4>${table(["Pedido","Estado","Repartidor","Solicitado","Acción"],orderRows)}</div><div><h4>Repartidores · servidor</h4>${table(["Nombre","Registro","Estado operativo","Última señal GPS","Teléfono"],riderRows)}</div></div><div class="panel"><h4>Ofertas de asignación · servidor</h4>${table(["Pedido","Estado oferta","ID repartidor","Ofertada"],offerRows)}</div><p class="muted">Última consulta: ${s.fetchedAt?new Date(s.fetchedAt).toLocaleString("es-MX"):"Esperando primera consulta"} · ${s.fetchedAt?"Datos consultados con la sesión autenticada":"Sin datos cargados"}</p></div>`;
}
function overview(){
 if(sessionAccessToken&&adminSessionUser)return remoteOperationsPanel();
 const d=db(),active=d.orders.filter(o=>!["delivered","cancelled"].includes(o.status)).length,avail=d.riders.filter(r=>r.active&&r.status==="available").length,rev=d.orders.filter(o=>o.status==="delivered").reduce((a,o)=>a+Number(o.amount),0);
 return `${remoteOperationsPanel()}${intro("Vista de demostración local","Estos indicadores son datos de este navegador; no representan la operación real de SPEED ARROW.")}<div class="notice warning"><strong>DATOS LOCALES · NO OPERATIVOS</strong>Los registros de esta vista no están sincronizados con Supabase. Para consultar la operación real, inicia sesión desde el botón superior.</div><div class="stats">${[["Pedidos locales",active,"Datos de demostración"],["Repartidores locales",avail,"No equivale a disponibilidad remota"],["Comercios locales",d.merchants.length,"En este dispositivo"],["Importe local",money(rev),"No es conciliación financiera"]].map(x=>`<div class="stat"><small>${x[0]}</small><strong>${x[1]}</strong><em>${x[2]}</em></div>`).join("")}</div><div class="grid"><div class="panel"><h3>Estados locales de pedidos</h3>${Object.entries(statuses).filter(([k])=>d.orders.some(o=>o.status===k)).map(([k,v])=>`<div class="activity-item">${v} <b style="float:right">${d.orders.filter(o=>o.status===k).length}</b></div>`).join("")||'<div class="empty">Aún no hay pedidos locales.</div>'}</div><div class="panel"><h3>Actividad local</h3>${d.activity.slice(0,5).map(a=>`<div class="activity-item"><strong>${esc(a.title)}</strong><p>${esc(a.detail)}</p><time>${new Date(a.at).toLocaleString("es-MX")}</time></div>`).join("")||'<div class="empty">Todavía no hay movimientos locales.</div>'}</div></div>`;
}
function orders(){
 const d=db();
 return `${intro("Gestión de pedidos","Crea pedidos, consulta sus datos y controla sus estados.","new-order","Nuevo pedido")}<div class="toolbar"><input id="orderSearch" class="field" placeholder="Buscar ID, cliente o comercio"><select id="orderFilter"><option value="">Todos los estados</option>${Object.entries(statuses).map(([k,v])=>`<option value="${k}">${v}</option>`).join("")}</select></div><div id="orderList">${orderCards(d.orders)}</div>`;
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

function dispatch(){
 if(sessionAccessToken&&adminSessionUser){
  const s=remoteOpsSnapshot||{},orders=s.orders||[],riders=s.riders||[],offers=s.offers||[];
  const queue=orders.filter(o=>["pending","scheduled","searching_rider","ready","assigned","picked_up","on_route"].includes(o.status));
  const available=riders.filter(r=>r.operational_available===true);
  const rows=queue.map(o=>row([esc(o.order_code||o.id),pill(o.status||"—",statusClass(o.status)),esc(o.assigned_rider_id||"Sin asignar"),o.requested_at?new Date(o.requested_at).toLocaleString("es-MX"):"—",["pending","scheduled","searching_rider","ready"].includes(o.status)&&!o.assigned_rider_id?`<button class="btn small" data-action="remote-dispatch" data-id="${esc(o.id)}">Asignar repartidor</button>`:"—"]));
  const riderRows=riders.map(r=>row([esc(r.legal_name||"Sin nombre"),pill(r.onboarding_status||"—",r.onboarding_status==="approved"?"green":"amber"),pill(r.operational_available?"Disponible y conectado":r.availability_status==="available"?"Declarado disponible · sin señal":r.availability_status==="busy"?"Ocupado":"Desconectado",r.operational_available?"green":r.availability_status==="available"?"red":"amber"),r.live_location?.updated_at?new Date(r.live_location.updated_at).toLocaleString("es-MX"):"Sin GPS registrado",esc(r.phone||"—")]));
  const offerRows=offers.slice(0,20).map(o=>row([esc(o.order?.order_code||o.order_id||"—"),pill(o.offer_status||"—",statusClass(o.offer_status)),esc(o.rider_id||"—"),o.offered_at?new Date(o.offered_at).toLocaleString("es-MX"):"—"]));
  return `${intro("Centro de despacho · operación real","Pedidos y repartidores consultados directamente en Supabase. Las asignaciones se ejecutan en el servidor.")}<div class="panel"><div class="record-head"><div><h3>Despacho conectado</h3><p class="muted">Sesión: ${esc(adminSessionUser.email||adminSessionUser.userId)}</p></div><button class="btn secondary small" data-action="admin-refresh">Actualizar ahora</button></div><div class="stats"><div class="stat"><small>Pedidos en cola</small><strong>${queue.length}</strong></div><div class="stat"><small>Repartidores aprobados</small><strong>${riders.filter(r=>r.onboarding_status==="approved").length}</strong></div><div class="stat"><small>Disponibles</small><strong>${available.length}</strong></div><div class="stat"><small>Ofertas recientes</small><strong>${offers.length}</strong></div></div>${s.error?`<p class="notice warning">${esc(s.error)}</p>`:""}${!s.fetchedAt?'<p class="muted">Consultando operación remota…</p>':""}${table(["Pedido","Estado","Repartidor","Solicitado","Acción"],rows)}<p class="muted">La disponibilidad se calcula con los registros remotos; no se utiliza el directorio local del navegador.</p></div><div class="panel"><h3>Repartidores · Supabase</h3>${table(["Nombre","Registro","Estado operativo","Última señal GPS","Teléfono"],riderRows)}</div><div class="panel"><h3>Ofertas de asignación · Supabase</h3>${table(["Pedido","Estado","Repartidor","Fecha"],offerRows)}</div>`;
 }
 const d=db(),queue=d.orders.filter(o=>["ready","assigned","picked_up","on_route"].includes(o.status));
 const engine=recommendDispatch(d);
 const pairs=groupingReadiness(d);
 const routeConfig=d.meta?.routeProvider||{};
 const routePanel=`<div class="panel"><h3>Proveedor de rutas</h3><p class="muted">Configura un endpoint OSRM o compatible. Puedes ejecutar una prueba real de conectividad con un pedido, un comercio y un repartidor que tengan coordenadas verificadas. La prueba no asigna pedidos.</p><div class="kv"><div>Endpoint<b>${routeConfig.baseUrl?esc(routeConfig.baseUrl):"No configurado"}</b></div><div>Perfil<b>${esc(routeConfig.profile||"driving")}</b></div><div>Demora máxima estimada<b>${Number(routeConfig.maxExistingOrderDelaySeconds??300)} s</b></div></div><div class="record-actions"><button class="btn secondary small" data-action="route-config">Configurar proveedor</button><button class="btn small" data-action="route-test">Probar conexión real</button></div></div>`;
 const groupingPanel=`<div class="panel"><h3>Evaluación de agrupaciones · ${pairs.length} combinaciones posibles</h3><p class="muted">Evalúa pares con rutas del proveedor configurado. Cada resultado es una propuesta; la asignación requiere aprobación expresa.</p>${pairs.length?pairs.slice(0,12).map(({a,b,missing,riders})=>{const key=`${a.id}::${b.id}`;const result=groupingResults.get(key);return `<div class="activity-item"><strong>${esc(a.id)} + ${esc(b.id)}</strong><p>${esc(a.customer)} · ${esc(a.destination)} / ${esc(b.customer)} · ${esc(b.destination)}</p>${missing.length?`${pill("Datos pendientes","amber")}<p class="muted">Bloqueos: ${missing.map(esc).join(" · ")}</p>`:riders.map(r=>`<button class="btn secondary small" data-action="evaluate-group" data-a="${esc(a.id)}" data-b="${esc(b.id)}" data-rider="${esc(r.id)}">Evaluar con ${esc(r.name)}</button>`).join(" ")}${result?`<div class="activity-item">${pill(result.accepted?"Propuesta viable":"No viable",result.accepted?"green":"red")}<p>${esc(result.reason||`${(result.metrics.addedDistanceMeters/1000).toFixed(2)} km adicionales · ${Math.round(result.metrics.addedDurationSeconds/60)} min adicionales · demora estimada ${Math.round(result.metrics.maxExistingOrderDelaySeconds/60)} min`)}</p>${result.accepted?`<button class="btn small" data-action="approve-group" data-a="${esc(a.id)}" data-b="${esc(b.id)}" data-rider="${esc(result.riderId)}">Aprobar y asignar ambos</button>`:""}</div>`:""}</div>`}).join(""):'<div class="empty">Se necesitan al menos dos pedidos en estado Listo y sin asignar.</div>'}${pairs.length>12?`<p class="muted">Se muestran las primeras 12 de ${pairs.length} combinaciones.</p>`:""}</div>`;
 const suggestions=engine.recommendations.map(x=>`<div class="activity-item"><strong>${esc(x.orderId)} · ${esc(x.destination)}</strong>${x.recommendation?`<p>Recomendación: <b>${esc(x.recommendation.riderName)}</b> · ${esc(x.recommendation.vehicleType)} · ${x.recommendation.activeLoad}/2 pedidos activos</p><p class="muted">Criterio: ${esc(x.basis)}</p>`:`<p>${esc(x.basis)}</p>`}</div>`).join("");
 return `${intro("Centro de despacho","Supervisa la cola y consulta recomendaciones preliminares del motor inteligente.")}<div class="notice"><strong>MOTOR INTELIGENTE · NIVEL 1</strong>Analiza carga activa y elegibilidad para recomendar. No asigna automáticamente ni simula GPS, distancias o tiempos de llegada.</div>${routePanel}${groupingPanel}${candidateSequencePanel(d)}<div class="panel"><h3>Recomendaciones · ${engine.recommendations.length} pedidos listos sin asignar</h3>${suggestions||'<div class="empty">No hay pedidos listos pendientes de asignación.</div>'}<div class="muted" style="margin-top:12px">Limitaciones: ${engine.limitations.map(esc).join(' ')}</div></div><div class="panel"><h3>Cola de despacho · ${queue.length} pedidos</h3>${queue.length?queue.map(o=>`<div class="activity-item"><strong>${esc(o.id)} · ${esc(o.customer)}</strong><p>${esc(o.destination)} · ${pill(statuses[o.status],statusClass(o.status))}</p><p>Repartidor: ${esc(riderForOrder(d,o))}</p><div class="record-actions">${o.status==="ready"&&!o.riderId?`<button class="btn small" data-action="prepare-sequence" data-id="${o.id}">Preparar secuencia verificada</button>`:""}${o.status==="ready"||o.status==="assigned"?`<button class="btn secondary small" data-action="assign-order" data-id="${o.id}">${o.riderId?"Cambiar repartidor":"Asignar manualmente"}</button>`:""}${o.status==="assigned"&&o.riderId?`<button class="btn secondary small" data-action="rider-reject" data-id="${o.id}">Registrar rechazo y reasignar</button>`:""}${nextStatuses(o.status).length?`<button class="btn secondary small" data-action="advance-order" data-id="${o.id}">Avanzar estado</button>`:""}</div></div>`).join(""):'<div class="empty">No hay pedidos en cola de despacho.</div>'}</div><div class="panel"><h3>Disponibilidad de repartidores</h3>${d.riders.map(r=>`<div class="activity-item"><strong>${esc(r.name)} · ${r.id}</strong><p>${r.active?pill(r.status==="available"?"Disponible":r.status==="busy"?"Ocupado":"Desconectado",statusClass(r.status)):pill("Suspendido","red")}</p></div>`).join("")||'<div class="empty">No hay repartidores registrados.</div>'}</div>`;
}
function riders(){
 const d=db();
 return `${intro("Directorio de repartidores","Administra perfiles locales y recibe solicitudes autenticadas desde Supabase.","new-rider","Registro local (demo)")}<div class="panel"><h3>Registro oficial de repartidores</h3><p class="muted">Este formulario crea una cuenta autenticada y registra el perfil y vehículo en JAZBELX DELIVERY NETWORK. Las solicitudes quedan pendientes de aprobación.</p><div class="record-actions"><button class="btn" data-action="remote-rider-register">Registrar repartidor en Supabase</button><span class="muted">Ciudad de operación: Ciudad Obregón</span></div></div>${adminRiderReviewPanel()}<div class="cards">${d.riders.map(r=>`<div class="record"><div class="record-head"><div><h3>${esc(r.name)}</h3><p>${r.id} · ${esc(r.phone||"Sin teléfono")}</p></div>${pill(r.active?(r.status==="available"?"Disponible":r.status==="busy"?"Ocupado":"Desconectado"):"Suspendido",r.active?statusClass(r.status):"red")}</div><div class="kv"><div>Vehículo<b>${esc(d.vehicles.find(v=>v.id===r.vehicleId)?.type||"Sin asignar")}</b></div><div>Última posición<b>${esc(coordinateLabel(r.latitude,r.longitude))}</b></div></div><div class="record-actions"><button class="btn secondary small" data-action="edit-rider" data-id="${r.id}">Editar</button><button class="btn secondary small" data-action="toggle-rider" data-id="${r.id}">${r.active?"Suspender":"Activar"}</button><button class="btn secondary small" data-action="rider-status" data-id="${r.id}">Disponibilidad</button></div></div>`).join("")||'<div class="panel empty">Registra el primer repartidor.</div>'}</div>`;
}
function adminRiderReviewPanel(){
 const cfg=db().meta?.supabasePublicConfig||{};
 const filterOptions=["all","applicant","under_review","approved","rejected","suspended"].map(x=>`<option value="${x}" ${riderApplicationFilter===x?"selected":""}>${({all:"Todas",applicant:"Pendientes",under_review:"En revisión",approved:"Aprobadas",rejected:"Rechazadas",suspended:"Suspendidas"})[x]}</option>`).join("");
 const rows=remoteRiderApplications.map(r=>`<div class="record"><div class="record-head"><div><h3>${esc(r.legal_name||"Sin nombre")}</h3><p>${esc(r.phone||"Sin teléfono")} · ${esc(r.rider_id)}</p><small class="muted">${r.created_at?new Date(r.created_at).toLocaleString("es-MX"):"Fecha no disponible"}</small></div>${pill(r.onboarding_status||"desconocido",r.onboarding_status==="approved"?"green":r.onboarding_status==="rejected"?"red":"amber")}</div><div class="activity-item">${(r.vehicles||[]).map(v=>`<p><b>${esc(({motorcycle:"Motocicleta",car:"Automóvil",bicycle:"Bicicleta"})[v.vehicle_type]||v.vehicle_type)}</b> · ${esc([v.make,v.model,v.model_year].filter(Boolean).join(" ")||"Sin marca/modelo")} · ${esc(v.registration_number||"Sin placa")} · ${esc(v.status||"")}</p>`).join("")||"Sin vehículo asociado"}</div>${["applicant","under_review"].includes(r.onboarding_status)?`<div class="record-actions"><button class="btn" data-action="review-rider" data-id="${esc(r.rider_id)}" data-decision="approve">Aprobar y habilitar vehículo</button><button class="btn danger" data-action="review-rider" data-id="${esc(r.rider_id)}" data-decision="reject">Rechazar solicitud</button></div>`:""}</div>`).join("");
 return `<div class="panel"><div class="record-head"><div><h3>Revisión administrativa · Supabase</h3><p class="muted">Solo platform_owner / platform_admin pueden consultar y resolver solicitudes. El permiso lo valida el servidor, no la interfaz.</p></div>${adminSessionUser?pill("Sesión verificada","green"):pill("Sin sesión admin","amber")}</div>${!cfg.url||!cfg.anonKey?`<p class="muted">Configura Supabase en Datos y respaldo.</p>`:!sessionAccessToken?`<button class="btn" data-action="admin-login">Iniciar sesión de propietario</button>`:`<div class="record-actions"><span class="muted">${esc(adminSessionUser?.email||"Sesión autenticada")}</span><span class="muted">Actualización automática cada 15 s</span><button class="btn secondary small" data-action="admin-refresh">Actualizar ahora</button><button class="btn secondary small" data-action="admin-logout">Cerrar sesión</button></div><div class="form-field" style="max-width:260px;margin:14px 0"><label for="riderApplicationFilter">Filtrar solicitudes</label><select id="riderApplicationFilter">${filterOptions}</select></div><p class="muted">${remoteRiderApplications.length} solicitudes cargadas en este navegador.</p>${rows||'<div class="empty">No hay solicitudes en este filtro. Pulsa Actualizar solicitudes.</div>'}`}</div>`;
}
function stopAdminAutoRefresh(){if(adminRefreshTimer){clearInterval(adminRefreshTimer);adminRefreshTimer=null}}
const ADMIN_SESSION_KEY="speed-arrow-admin-session-v1";
function saveAdminSession(){try{if(!adminRefreshToken)return;localStorage.setItem(ADMIN_SESSION_KEY,JSON.stringify({refreshToken:adminRefreshToken,expiresAt:adminSessionExpiresAt,email:adminSessionUser?.email||null,projectUrl:db().meta?.supabasePublicConfig?.url||""}))}catch(error){toast("No se pudo conservar la sesión en este navegador.")}}
function clearAdminSession(){try{localStorage.removeItem(ADMIN_SESSION_KEY)}catch{}adminRefreshToken="";adminSessionExpiresAt=0;sessionAccessToken="";adminSessionUser=null;stopAdminAutoRefresh();if(adminSessionRefreshTimer)clearTimeout(adminSessionRefreshTimer);adminSessionRefreshTimer=null;remoteRiderApplications=[];remoteOpsSnapshot=null;remoteIntegrationSnapshot=null}
async function renewAdminSession(){if(adminRenewPromise)return adminRenewPromise;if(!adminRefreshToken)return false;adminRenewPromise=(async()=>{const cfg=db().meta?.supabasePublicConfig;if(!cfg?.url||!cfg?.anonKey)throw new Error("Falta la configuración de Supabase.");const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:"temporary-refresh-token-placeholder-000000000000000000000000000000"});const renewed=await adapter.refreshSession(adminRefreshToken);const nextAccess=renewed.accessToken,nextRefresh=renewed.refreshToken,nextExpiry=Number(renewed.expiresAt||0)*1000;const authed=createDeliverySupabaseAdapter({config:cfg,accessToken:nextAccess});const verified=await authed.verifySession();sessionAccessToken=nextAccess;adminRefreshToken=nextRefresh;adminSessionExpiresAt=nextExpiry;adminSessionUser=verified;saveAdminSession();scheduleAdminSessionRefresh();return true})().finally(()=>{adminRenewPromise=null});return adminRenewPromise}
function scheduleAdminSessionRefresh(){if(adminSessionRefreshTimer)clearTimeout(adminSessionRefreshTimer);if(!adminRefreshToken)return;const untilExpiry=adminSessionExpiresAt?adminSessionExpiresAt-Date.now():3600000;const delay=Math.max(60000,Math.min(untilExpiry-120000,45*60*1000));adminSessionRefreshTimer=setTimeout(async()=>{try{await renewAdminSession();if(sessionAccessToken)await refreshAdminRiders({silent:true})}catch(error){toast("No se pudo renovar la sesión. Vuelve a iniciar sesión.");clearAdminSession();render()}},delay)}
async function restoreAdminSession(){if(sessionAccessToken&&adminSessionUser)return true;if(adminRestorePromise)return adminRestorePromise;adminRestorePromise=(async()=>{try{const raw=localStorage.getItem(ADMIN_SESSION_KEY);if(!raw)return;const saved=JSON.parse(raw);const cfg=db().meta?.supabasePublicConfig;if(!saved?.refreshToken||!cfg?.url||saved.projectUrl&&saved.projectUrl!==cfg.url){clearAdminSession();return}adminRefreshToken=saved.refreshToken;await renewAdminSession();await refreshAdminRiders({silent:true});startAdminAutoRefresh();refreshAdminNotifications({silent:true});render()}catch(error){if(/invalid.*refresh|refresh token.*(expired|not found|already used)|session_not_found/i.test(String(error?.message||error))){clearAdminSession();toast("La sesión fue revocada. Inicia sesión nuevamente.")}else{toast("Conexión temporalmente inestable. Conservamos la sesión e intentaremos reconectar.");setTimeout(()=>restoreAdminSession(),5000)}}finally{adminRestorePromise=null}})();return adminRestorePromise}
function startAdminAutoRefresh(){stopAdminAutoRefresh();adminRefreshTimer=setInterval(()=>{if(sessionAccessToken&&!document.hidden){refreshAdminRiders({silent:true});if(currentView==="integrations")refreshAdminIntegrations({silent:true});refreshAdminNotifications({silent:true})}},15000)}
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&adminRefreshToken&&adminSessionExpiresAt&&adminSessionExpiresAt-Date.now()<2*60*1000)renewAdminSession().catch(()=>toast("Reconectando sesión; no se cerró."))});
window.addEventListener("pageshow",()=>{if(adminRefreshToken&&!sessionAccessToken)restoreAdminSession();else if(adminRefreshToken&&adminSessionExpiresAt&&adminSessionExpiresAt-Date.now()<2*60*1000)renewAdminSession().catch(()=>toast("Reconectando sesión; no se cerró."))});
async function adminLogin(){
 const cfg=db().meta?.supabasePublicConfig;if(!cfg?.url||!cfg?.anonKey){toast("Configura primero Supabase.");return}
 openModal("Acceso administrativo SPEED ARROW","Inicia sesión con la cuenta propietaria. La contraseña no se almacena y el token vive solo en memoria.",[{name:"email",label:"Correo del propietario",type:"email",required:true},{name:"password",label:"Contraseña",type:"password",required:true}],{},async f=>{try{const anonAdapter=createDeliverySupabaseAdapter({config:cfg,accessToken:"temporary-registration-token-placeholder-000000000000000000000000000000"});const signed=await anonAdapter.signIn(f);sessionAccessToken=signed.accessToken;adminRefreshToken=signed.refreshToken||"";adminSessionExpiresAt=Number(signed.expiresAt||0)*1000;const adapter=createDeliverySupabaseAdapter({config:cfg,accessToken:sessionAccessToken});adminSessionUser=await adapter.verifySession();saveAdminSession();scheduleAdminSessionRefresh();const result=await adapter.listRiderApplications(riderApplicationFilter);remoteRiderApplications=result?.applications||[];remoteOpsSnapshot=await enrichAdminGpsSnapshot(await adapter.loadOperationalSnapshot());startAdminAutoRefresh();refreshAdminNotifications({silent:true});render();toast(`Acceso autenticado: ${adminSessionUser.email||adminSessionUser.userId}`);return ""}catch(error){clearAdminSession();return `No se pudo validar acceso de propietario: ${error.message||error}`}});
}
async function enrichAdminGpsSnapshot(snapshot){
 if(!snapshot||!sessionAccessToken)return snapshot;
 try{
  const cfg=db().meta?.supabasePublicConfig;
  const response=await fetch(cfg.url+"/functions/v1/rider-location",{method:"GET",headers:{apikey:cfg.anonKey,Authorization:"Bearer "+sessionAccessToken},cache:"no-store"});
  const payload=await response.json().catch(()=>({}));
  if(!response.ok)throw new Error(payload.message||payload.error||"No se pudieron consultar las señales GPS.");
  snapshot.locations=Array.isArray(payload.locations)?payload.locations:[];
  snapshot.gpsFetchedAt=payload.fetchedAt||new Date().toISOString();
  const byRider=new Map(snapshot.locations.map(location=>[location.rider_id,location]));
  snapshot.riders=(snapshot.riders||[]).map(r=>{const live=byRider.get(r.id)||null;const recent=live?.is_recent===true;return {...r,live_location:live,gps_recent:recent,operational_available:r.onboarding_status==="approved"&&r.availability_status==="available"&&recent};});
 }catch(error){
  snapshot.unavailable={...(snapshot.unavailable||{}),locations:String(error?.message||error)};
  snapshot.riders=(snapshot.riders||[]).map(r=>({...r,live_location:null,gps_recent:false,operational_available:false}));
 }
 return snapshot;
}
async function refreshAdminLiveMap(force=false){
 const el=document.getElementById("saAdminMap");if(!el||!sessionAccessToken)return;
 if(adminMapLoading)return adminMapLoading;
 if(!force&&Date.now()-adminMapLastRefresh<30000)return;
 adminMapLoading=(async()=>{
  try{
   const cfg=db().meta?.supabasePublicConfig;
   const countBefore=document.getElementById("saAdminMapCount");if(countBefore)countBefore.textContent="Conectando mapa…";
   const response=await fetch(cfg.url+"/functions/v1/rider-location",{method:"GET",headers:{apikey:cfg.anonKey,Authorization:"Bearer "+sessionAccessToken},cache:"no-store"});
   const payload=await response.json().catch(()=>({}));
   if(!response.ok)throw new Error(payload.message||payload.error||"No se pudieron consultar ubicaciones GPS.");
   const snapshot=remoteOpsSnapshot||{};
   await mountAdminMap({locations:payload.locations||[],orders:(snapshot.orders||[]).filter(o=>!["delivered","completed","cancelled"].includes(o.status))});
   const count=document.getElementById("saAdminMapCount");
   if(count){const locations=payload.locations||[],recent=locations.filter(x=>x.is_recent!==false).length,stale=locations.length-recent;count.textContent=recent+" repartidor(es) en vivo"+(stale?" · "+stale+" última(s) ubicación(es) sin señal":"") ;}
   requestAnimationFrame(()=>{const mapEl=document.getElementById("saAdminMap");if(mapEl){mapEl.style.height="420px";mapEl.style.minHeight="420px";mapEl.style.display="block";}});
   adminMapLastRefresh=Date.now();
  }catch(error){const count=document.getElementById("saAdminMapCount");if(count)count.textContent="Error de conexión GPS/mapa";const mapEl=document.getElementById("saAdminMap");if(mapEl)mapEl.innerHTML='<div class="sa-map-fallback">No se pudo consultar la ubicación de los repartidores.<br>'+esc(error.message||"Error de conexión")+'</div>';console.warn("Mapa operativo SPEED ARROW:",error)}
  finally{adminMapLoading=null}
 })();
 return adminMapLoading;
}
async function refreshAdminRiders(options={}){try{const adapter=createDeliverySupabaseAdapter({config:db().meta.supabasePublicConfig,accessToken:sessionAccessToken});adminSessionUser=await adapter.verifySession();const result=await adapter.listRiderApplications(riderApplicationFilter);remoteRiderApplications=result?.applications||[];remoteOpsSnapshot=await enrichAdminGpsSnapshot(await adapter.loadOperationalSnapshot());if(currentView==="riders")render();else if(currentView==="overview")refreshAdminLiveMap(true);if(!options.silent)toast(`${remoteRiderApplications.length} solicitudes consultadas.`)}catch(error){if(!options.silent)toast(`El servidor denegó la consulta: ${error.message||error}`)}}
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
function vehicles(){
 const d=db();
 return `${intro("Flota y vehículos","Administra tipo, capacidad y disponibilidad.","new-vehicle","Registrar vehículo")}${table(["ID","Tipo","Placa","Capacidad","Estado","Acción"],d.vehicles.map(v=>row([v.id,v.type,v.plate||"—",v.capacity,pill(({available:"Disponible",busy:"En servicio",maintenance:"Mantenimiento"})[v.status]||v.status,statusClass(v.status)),`<button class="btn secondary small" data-action="edit-vehicle" data-id="${v.id}">Editar</button>`])))}`;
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
 const localItems=db().notifications||[],remote=remoteAdminNotifications;
 const remoteHtml=remote.map(n=>`<div class="activity-item ${n.read_at||n.status==="sent"?"notification-read":"notification-unread"}"><div class="notification-head"><strong>${esc(n.title)}</strong>${pill(n.read_at?"Atendida":n.status==="sent"?"Enviada":"Nueva",n.status==="sent"?"gray":"amber")}</div><p>${esc(n.body)}</p><small class="muted">${esc(n.category==="admin_new_rider"?"Nuevo repartidor":"Nuevo pedido")} · ${new Date(n.created_at).toLocaleString("es-MX")}</small><div class="record-actions"><button class="btn secondary small" data-action="admin-notification-read" data-id="${esc(n.id)}">Marcar atendida</button></div></div>`).join("");
 return `${intro("Centro de notificaciones","Avisos generados directamente por los registros reales de SPEED ARROW.")}<div class="panel"><div class="record-head"><div><h3>Alertas administrativas</h3><p class="muted">Nuevos repartidores y pedidos recibidos desde el backend.</p></div><div class="record-actions"><button class="btn secondary small" data-action="admin-notifications-refresh">Actualizar</button><button class="btn small" data-action="admin-enable-push">Activar notificaciones en este dispositivo</button></div></div>${sessionAccessToken?remoteHtml||'<div class="empty">No hay alertas administrativas nuevas.</div>':'<div class="empty">Inicia sesión como administrador para consultar alertas del servidor.</div>'}</div><div class="panel"><h3>Historial local de este dispositivo</h3>${localItems.length?localItems.slice(0,20).map(n=>`<div class="activity-item"><strong>${esc(n.title)}</strong><p>${esc(n.message)}</p><small class="muted">${new Date(n.createdAt).toLocaleString("es-MX")}</small></div>`).join(""):'<div class="empty">Sin avisos locales.</div>'}</div>`;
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
   const result=await adapter.signUpRiderAccount({...f,profilePhoto:f.profilePhoto,emailRedirectTo:"https://repartidores.ofertzone.com/rider.html"});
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
 modalRoot.querySelector("#dataForm").onsubmit=async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.target).entries());const err=await onSave(data);if(err){toast(err);return}if(modalRoot.innerHTML){modalRoot.innerHTML="";render();toast(modalCompletionToast);modalCompletionToast="Cambios guardados en este dispositivo."}};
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

async function dispatchRemoteOrder(orderId){if(!sessionAccessToken||!adminSessionUser){toast("Inicia sesión como administrador.");return}if(!confirm("¿Iniciar el despacho de este pedido en SPEED ARROW? Solo se ofrecerá a repartidores aprobados y vehículos que superen las validaciones vigentes."))return;try{const adapter=createDeliverySupabaseAdapter({config:db().meta.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.verifySession();const result=await adapter.startDeliveryDispatch({orderId,ttlSeconds:180});await refreshAdminRiders({silent:true});if(result?.offer_created||result?.offer){toast("Despacho iniciado. La oferta se enviará al repartidor elegible.");}else if(Number(result?.eligible_candidates)===0){toast("No hay repartidores elegibles. Revisa el expediente y vehículo; no se forzó la asignación.");}else{toast(result?.reason||"El servidor procesó la solicitud de despacho.");}}catch(error){const message=String(error?.message||error||"");if(/oferta pendiente|23505|409/i.test(message)){await refreshAdminRiders({silent:true});toast("Este pedido ya tiene una oferta activa. No se creó otra; espera la respuesta del repartidor o el vencimiento de la oferta.");return;}toast("No se pudo iniciar el despacho: "+message);}}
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

async function reviewDeliveryAccrual(id,decision){
 const notes=prompt(decision==="approve"?"Nota de aprobación (opcional):":"Motivo de anulación:");
 if(notes===null)return;
 try{const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.verifySession();await adapter.adminReviewRiderCompensation(id,decision,notes);await refreshAdminSettlements({silent:true});toast(decision==="approve"?"Devengo aprobado.":"Devengo anulado.");}catch(error){toast("No se pudo actualizar el devengo: "+(error.message||error));}
}
async function payDeliveryAccrual(id,riderId){
 const reference=prompt("Referencia de transferencia o recibo de efectivo (obligatoria):");
 if(reference===null)return;
 if(reference.trim().length<3){toast("La referencia debe tener al menos 3 caracteres.");return;}
 const method=prompt("Método de pago: escribe bank_transfer, cash u other","bank_transfer");
 if(method===null)return;
 try{const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.verifySession();await adapter.adminRecordRiderCompensationSettlement(riderId,[id],method.trim(),reference.trim());await refreshAdminSettlements({silent:true});toast("Pago registrado y vinculado al devengo.");}catch(error){toast("No se pudo registrar el pago: "+(error.message||error));}
}

function handleAction(a){
 const id=a.dataset.id;
 switch(a.dataset.action){
 case "new-order":newOrder();break;
 case "edit-order":newOrder(db().orders.find(o=>o.id===id));break;
 case "advance-order":advanceOrder(id);break;
 case "assign-order":if(sessionAccessToken&&adminSessionUser){(async()=>{try{const adapter=createDeliverySupabaseAdapter({config:db().meta.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.verifySession();let snapshot=remoteOpsSnapshot;if(!snapshot?.orders?.length)snapshot=await adapter.loadOperationalSnapshot();const remoteOrder=(snapshot?.orders||[]).find(o=>o.id===id||o.order_code===id);if(!remoteOrder){toast("El pedido no aparece en Supabase. Actualiza los datos; no se usará la lista local para asignarlo.");remoteOpsSnapshot=snapshot||remoteOpsSnapshot;return;}dispatchRemoteOrder(remoteOrder.id);}catch(error){toast("No se pudo localizar el pedido remoto: "+(error.message||error));}})();}else assignOrder(id);break;
 case "remote-dispatch":dispatchRemoteOrder(id);break;
 case "rider-reject":reassignAfterRiderRejection(id);break;
 case "rider-accept":acceptRiderAssignment(id);break;
 case "rider-inbox-reject":rejectFromRiderInbox(id);break;
 case "load-remote-rider-inbox":loadRemoteRiderInbox();break;
 case "monitor-remote-order":monitorRemoteOrder(id);break;
 case "respond-remote-offer":respondRemoteOffer(id,a.dataset.response);break;
 case "route-config":configureRouteProvider();break;
 case "supabase-config":configureSupabase();break;
 case "supabase-sync":connectAndSync();break;
 case "supabase-clear-session":clearAdminSession();render();toast("Token eliminado de la memoria de esta página.");break;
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
  case "admin-notifications-refresh":refreshAdminNotifications();break;
  case "admin-enable-push":enableAdminPush();break;
  case "admin-notification-read":markAdminNotificationRead(id);break;
 case "admin-integrations-refresh":remoteIntegrationSnapshot=null;refreshAdminIntegrations();break;
 case "admin-referrals-refresh":remoteReferralSnapshot=null;refreshAdminReferrals();break;
 case "admin-settlements-refresh":remoteSettlementSnapshot=null;refreshAdminSettlements();break;
 case "admin-support-refresh":remoteSupportSnapshot=null;refreshAdminSupport();break;
 case "review-delivery-accrual":reviewDeliveryAccrual(id,a.dataset.decision);break;
 case "pay-delivery-accrual":payDeliveryAccrual(id,a.dataset.rider);break;
 case "referral-filter":referralFilter=a.dataset.filter||"all";render();break;
 case "review-referral":reviewReferral(id,a.dataset.decision);break;
 case "pay-referral":payReferral(id);break;
 case "view-referral-audit":loadReferralAudit(id);break;
 case "refresh-referral-audit":loadReferralAudit(id);break;
 case "new-integrated-merchant":createIntegratedMerchant();break;
 case "approve-integrated-merchant":approveIntegratedMerchant(id,a.dataset.merchantId);break;
 case "issue-integrated-credential":issueIntegratedCredential(id,a.dataset.merchantId,a.dataset.name);break;
 case "admin-logout":clearAdminSession();render();toast("Sesión administrativa cerrada en esta página.");break;
 case "review-rider":decideAdminRider(id,a.dataset.decision);break;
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
app.addEventListener("change",e=>{if(e.target.id==="supportStatusFilter"){selectedSupportFilter=e.target.value;remoteSupportSnapshot=null;refreshAdminSupport({silent:true});}});
app.addEventListener("submit",async e=>{const form=e.target.closest(".admin-support-update");if(!form)return;e.preventDefault();const data=Object.fromEntries(new FormData(form).entries()),button=form.querySelector('button[type="submit"]');try{button.disabled=true;button.textContent="GUARDANDO…";const adapter=createDeliverySupabaseAdapter({config:db().meta?.supabasePublicConfig,accessToken:sessionAccessToken});await adapter.verifySession();await adapter.adminUpdateRiderSupportTicket({ticketId:form.dataset.ticket,status:data.status,priority:data.priority,message:String(data.message||"").trim()||null});remoteSupportSnapshot=null;await refreshAdminSupport({silent:true});toast("Seguimiento del reporte guardado.");}catch(error){toast("No se pudo actualizar el reporte: "+(error.message||error));button.disabled=false;button.textContent="Guardar seguimiento";}});
app.addEventListener("input",e=>{if(e.target.id==="orderSearch"||e.target.id==="orderFilter")filterOrders()});
app.addEventListener("change",e=>{if(e.target.id==="orderSearch"||e.target.id==="orderFilter")filterOrders();if(e.target.id==="riderProfile"){selectedRiderId=e.target.value;render()}if(e.target.id==="riderApplicationFilter"){riderApplicationFilter=e.target.value;refreshAdminRiders()}});
function filterOrders(){const q=(document.querySelector("#orderSearch")?.value||"").toLowerCase(),f=document.querySelector("#orderFilter")?.value||"";const rows=db().orders.filter(o=>{const m=db().merchants.find(x=>x.id===o.merchantId)?.name||"";return(!f||o.status===f)&&[o.id,o.customer,m,o.destination].some(x=>String(x).toLowerCase().includes(q))});const list=document.querySelector("#orderList");if(list)list.innerHTML=orderCards(rows)}
const adminAccessHeader=document.querySelector(".header-right");
if(adminAccessHeader&&!document.querySelector("#adminAccessBtn")){
 const button=document.createElement("button");button.id="adminAccessBtn";button.type="button";button.className="btn";button.style.cssText="white-space:nowrap;min-height:36px;padding:9px 12px;font-size:11px";
 adminAccessHeader.prepend(button);
 button.addEventListener("click",()=>{
  if(sessionAccessToken&&adminSessionUser){if(confirm("¿Cerrar la sesión administrativa en este dispositivo?")){clearAdminSession();render();toast("Sesión administrativa cerrada.");}return;}
  const cfg=db().meta?.supabasePublicConfig;
  if(!cfg?.url||!cfg?.anonKey){currentView="settings";render();toast("Configura la URL y la clave pública de Supabase en este dispositivo para habilitar el inicio de sesión.");return;}
  adminLogin();
 });
}
render();
restoreAdminSession();