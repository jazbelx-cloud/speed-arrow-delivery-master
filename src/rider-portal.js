import {createDeliverySupabaseAdapter} from "./supabase-client.js?v=0.5.3";
import {enableDeliveryPush} from "./push-client.js?v=0.5.3";
import {mountRiderMap} from "./live-map.js?v=0.5.3";
const SUPABASE_URL="https://vznwhugakgeqxruhjldn.supabase.co";
const SUPABASE_PUBLIC_KEY="sb_publishable__Jp0lUwJYO1PMp0WVPZaqA_u4vPAFTJ";
const STORE_KEY="jazbelx_delivery_master_02",root=document.querySelector("#riderPortal");
let deferredInstallPrompt=null;
window.addEventListener("beforeinstallprompt",event=>{event.preventDefault();deferredInstallPrompt=event;const button=document.querySelector("#installRiderApp");if(button){button.disabled=false;button.textContent="Descargar app";button.dataset.ready="1";}});
window.addEventListener("appinstalled",()=>{deferredInstallPrompt=null;const button=document.querySelector("#installRiderApp");if(button){button.textContent="App instalada";button.disabled=true;button.dataset.ready="0";}});
let nativeAvailabilitySynced=false;
let accessToken=localStorage.getItem("speed_arrow_rider_access_token")||sessionStorage.getItem("speed_arrow_rider_token")||"",adapter=null,profile=null,profileVehicle=null,referralDashboard=null,financeData=null,currentTab="home",pendingOffers=[],activeDeliveries=[],supportTickets=[],supportLoading=false,busy=false,gpsWatchId=null,lastLocationSentAt=0,currentPosition=null,toastTimer=null,offerPollTimer=null,offersLoading=false,seenOfferIds=readSeenOfferIds(),offersInitialized=false,audioContext=null,sessionRefreshTimer=null,requestedOfferId=new URLSearchParams(location.search).get("offer")||"",requestedOrderId=new URLSearchParams(location.search).get("order")||"";
function readSeenOfferIds(){try{return new Set(JSON.parse(localStorage.getItem("speed_arrow_seen_offers")||"[]").filter(x=>typeof x==="string"))}catch{return new Set()}}
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function config(){return {url:SUPABASE_URL,anonKey:SUPABASE_PUBLIC_KEY}}
let nativeRefreshSequence=0;
const nativeRefreshPending=new Map();
window.__saNativeSessionRefreshResult=function(callbackId,raw){
 const pending=nativeRefreshPending.get(callbackId);
 if(!pending)return;
 nativeRefreshPending.delete(callbackId);
 clearTimeout(pending.timer);
 try{
  const body=JSON.parse(raw||"{}");
  if(body.error)throw new Error(body.error);
  if(!body.access_token||!body.refresh_token)throw new Error("Android no devolvió una sesión renovada válida.");
  pending.resolve({
   accessToken:body.access_token,
   refreshToken:body.refresh_token,
   expiresAt:body.expires_at||(body.expires_in?Math.floor(Date.now()/1000)+Number(body.expires_in):null),
   user:body.user||null
  });
 }catch(error){pending.reject(error)}
};
function requestNativeSessionRefresh(refreshToken){
 return new Promise((resolve,reject)=>{
  if(!window.AndroidRider?.refreshSession){reject(new Error("El servicio nativo de sesión no está disponible."));return}
  const callbackId="sa_refresh_"+(++nativeRefreshSequence);
  const timer=setTimeout(()=>{
   nativeRefreshPending.delete(callbackId);
   reject(new Error("Android tardó demasiado en renovar la sesión. Inténtalo de nuevo."));
  },25000);
  nativeRefreshPending.set(callbackId,{resolve,reject,timer});
  try{window.AndroidRider.refreshSession(callbackId,refreshToken)}
  catch(error){clearTimeout(timer);nativeRefreshPending.delete(callbackId);reject(error)}
 });
}
let sessionRefreshPromise=null;
function persistRiderSession(session){
 accessToken=String(session?.accessToken||"");
 if(!accessToken)throw new Error("Supabase no devolvió un token de acceso.");
 sessionStorage.setItem("speed_arrow_rider_token",accessToken);
 localStorage.setItem("speed_arrow_rider_access_token",accessToken);
 if(session?.refreshToken)localStorage.setItem("speed_arrow_rider_refresh_token",session.refreshToken);else localStorage.removeItem("speed_arrow_rider_refresh_token");
 if(session?.expiresAt)localStorage.setItem("speed_arrow_rider_expires_at",String(session.expiresAt));else localStorage.removeItem("speed_arrow_rider_expires_at");
 adapter=createDeliverySupabaseAdapter({config:config(),accessToken});
 scheduleSessionRefresh();
 syncNativeRiderSession();
}
function syncNativeRiderSession(){
 try{if(window.AndroidRider&&accessToken)window.AndroidRider.syncSession(accessToken,localStorage.getItem("speed_arrow_rider_refresh_token")||"",Number(localStorage.getItem("speed_arrow_rider_expires_at")||0));}catch(e){console.warn("SPEED ARROW Android session:",e)}
}
let nativeRestoreReady=!window.AndroidRider,portalInitStarted=false,nativeRestoreTimer=null;
function startPortalInit(){if(portalInitStarted)return;portalInitStarted=true;init();}
window.__saRestoreNativeSession=function(raw){
 if(nativeRestoreReady)return;
 nativeRestoreReady=true;
 if(nativeRestoreTimer!==null){clearTimeout(nativeRestoreTimer);nativeRestoreTimer=null;}
 try{
  if(raw){
   const session=JSON.parse(raw),restoredAccess=String(session?.access_token||"");
   if(restoredAccess.length>=30){
    accessToken=restoredAccess;
    sessionStorage.setItem("speed_arrow_rider_token",restoredAccess);
    localStorage.setItem("speed_arrow_rider_access_token",restoredAccess);
    if(session.refresh_token)localStorage.setItem("speed_arrow_rider_refresh_token",String(session.refresh_token));else localStorage.removeItem("speed_arrow_rider_refresh_token");
    if(session.expires_at)localStorage.setItem("speed_arrow_rider_expires_at",String(session.expires_at));else localStorage.removeItem("speed_arrow_rider_expires_at");
    adapter=createDeliverySupabaseAdapter({config:config(),accessToken});
   }
  }
  if(accessToken)syncNativeRiderSession();
 }catch(error){console.warn("No se pudo restaurar la sesión nativa SPEED ARROW:",error)}
 startPortalInit();
};
if(!nativeRestoreReady){nativeRestoreTimer=setTimeout(()=>{if(nativeRestoreReady)return;nativeRestoreReady=true;if(accessToken)syncNativeRiderSession();startPortalInit();},8500);}
function clearRiderSession(){
 accessToken="";
 sessionStorage.removeItem("speed_arrow_rider_token");
 localStorage.removeItem("speed_arrow_rider_access_token");
 localStorage.removeItem("speed_arrow_rider_refresh_token");
 localStorage.removeItem("speed_arrow_rider_expires_at");
 if(sessionRefreshTimer!==null){clearInterval(sessionRefreshTimer);sessionRefreshTimer=null;}
 try{if(window.AndroidRider)window.AndroidRider.clearSession();}catch(e){}
}
function storedAccessTokenExpiresAt(){
 const saved=Number(localStorage.getItem("speed_arrow_rider_expires_at")||0);
 if(Number.isFinite(saved)&&saved>0)return saved;
 try{
  const payload=accessToken.split(".")[1];
  if(!payload)return 0;
  const normalized=payload.replace(/-/g,"+").replace(/_/g,"/");
  const claims=JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length/4)*4,"=")));
  return Number(claims.exp)||0;
 }catch{return 0}
}
async function refreshRiderSession(force=false){
 if(sessionRefreshPromise)return sessionRefreshPromise;
 sessionRefreshPromise=(async()=>{
  const refreshToken=localStorage.getItem("speed_arrow_rider_refresh_token");
  const expiresAt=storedAccessTokenExpiresAt();
  if(!refreshToken)return false;
  // Missing expiry metadata is not proof that a session is expired. Validate
  // the current access token first instead of blocking every cold start on a
  // native refresh request that may take 25 seconds on a weak connection.
  if(!force&&(!expiresAt||expiresAt>Date.now()/1000+120))return false;
  const session=window.AndroidRider
   ?await requestNativeSessionRefresh(refreshToken)
   :await createDeliverySupabaseAdapter({config:config(),accessToken}).refreshSession(refreshToken);
  persistRiderSession(session);
  return true;
 })().finally(()=>{sessionRefreshPromise=null});
 return sessionRefreshPromise;
}
function scheduleSessionRefresh(){
 if(sessionRefreshTimer!==null)clearInterval(sessionRefreshTimer);
 sessionRefreshTimer=setInterval(()=>refreshRiderSession(false).catch(err=>console.warn("Renovación de sesión SPEED ARROW:",err.message)),60000);
}

function notice(t){root.innerHTML='<div class="rider-card"><h2>SPEED ARROW</h2><p>'+esc(t)+'</p></div>'}
async function request(path,opts={}){const c=config(),r=await fetch(c.url+path,{...opts,headers:{apikey:c.anonKey,Authorization:"Bearer "+accessToken,"Content-Type":"application/json",...(opts.headers||{})}}),raw=await r.text();let j={};try{j=raw?JSON.parse(raw):{}}catch{j={message:raw.slice(0,300)}}if(!r.ok)throw new Error(j.message||j.msg||j.error_description||j.error||"Error HTTP "+r.status);return j}
function form(title,desc,fields,submit,extra=""){root.innerHTML='<div class="rider-card"><h2>'+title+'</h2><p class="muted">'+desc+'</p><form id="riderForm">'+fields.map(f=>'<div class="form-field"><label>'+f.label+((f.required||f.conditionalRequired)?' <span aria-hidden="true" style="color:#dc2626;font-weight:700">*</span>':'')+'</label>'+(f.options?'<select class="field" name="'+f.name+'" '+(f.required?'required':'')+'>'+f.options.map(o=>'<option value="'+o[0]+'">'+o[1]+'</option>').join('')+'</select>':'<input class="field" name="'+f.name+'" '+(f.type?'type="'+f.type+'"':'')+' '+(f.accept?'accept="'+f.accept+'"':'')+' '+(f.required?'required':'')+' />')+(f.hint?'<small class="muted" style="display:block;margin-top:5px">'+f.hint+'</small>':'')+'</div>').join('')+'<p class="muted"><span style="color:#dc2626;font-weight:700">*</span> Campo obligatorio.</p><button class="btn" type="submit">Continuar</button><p id="formError" class="muted"></p></form>'+extra+'</div>';document.querySelector("#riderForm").addEventListener("submit",async e=>{e.preventDefault();const error=document.querySelector("#formError");try{await submit(Object.fromEntries(new FormData(e.currentTarget)))}catch(err){error.textContent=err.message}})}
async function loadProfile(){const u=await adapter.verifySession(),rows=await request("/rest/v1/riders?select=id,legal_name,phone,onboarding_status,availability_status,profile_photo_path&user_id=eq."+encodeURIComponent(u.userId)+"&limit=1");profile=rows[0]||null;if(!profile&&u.userMetadata?.rider_registration===true){const m=u.userMetadata;await adapter.registerRider({legalName:m.display_name,phone:m.phone,vehicleType:m.vehicle_type,registrationNumber:m.registration_number,make:m.make,model:m.model,modelYear:m.model_year});return loadProfile()}if(profile?.profile_photo_path){try{profile.profilePhotoUrl=await adapter.createRiderProfilePhotoUrl(profile.profile_photo_path,u.userId)}catch(photoError){console.warn("Fotografía de perfil:",photoError.message);profile.profilePhotoUrl=null}}profileVehicle=null;if(profile){const vehicles=await request("/rest/v1/vehicles?select=id,vehicle_type,registration_number,make,model,model_year,status& rider_id=eq."+encodeURIComponent(profile.id)+"&order=created_at.asc&limit=1".replace("& ","&"));profileVehicle=vehicles[0]||null;}if(!profile||!profileVehicle){form("Completa tu solicitud","Completa los datos básicos para crear tu perfil. Los datos bancarios y la fotografía son opcionales y puedes agregarlos después.",[{name:"legalName",label:"Nombre completo",required:true},{name:"phone",label:"Teléfono",required:true},{name:"vehicleType",label:"Vehículo",options:[["motorcycle","Motocicleta"],["car","Automóvil"],["bicycle","Bicicleta"]]},{name:"registrationNumber",label:"Placa / identificación (moto y automóvil)",conditionalRequired:true},{name:"make",label:"Marca (moto y automóvil)",conditionalRequired:true},{name:"model",label:"Modelo (moto y automóvil)",conditionalRequired:true},{name:"modelYear",label:"Año",type:"number"},{name:"bankName",label:"Banco (opcional)"},{name:"accountHolder",label:"Titular de la cuenta (opcional)"},{name:"clabe",label:"CLABE (opcional)",hint:"Puedes agregarla después desde tu perfil."},{name:"profilePhoto",label:"Foto de perfil (opcional)",type:"file",accept:"image/jpeg,image/png,image/webp"}],async f=>{const bankStarted=!!(String(f.bankName||"").trim()||String(f.accountHolder||"").trim()||String(f.clabe||"").trim());f.clabe=String(f.clabe||"").replace(/\D/g,"");if(bankStarted&&(!String(f.bankName||"").trim()||!String(f.accountHolder||"").trim()||!/^\d{18}$/.test(f.clabe)))throw new Error("Si deseas registrar tus datos bancarios ahora, completa banco, titular y CLABE de 18 dígitos. Puedes agregarlos después.");if(f.profilePhoto&&f.profilePhoto.size>5*1024*1024)throw new Error("La fotografía no debe superar 5 MB.");if(!["motorcycle","car","bicycle"].includes(f.vehicleType))throw new Error("Selecciona el tipo de vehículo para continuar.");if(f.vehicleType==="bicycle"){f.registrationNumber="";f.make="";f.model="";f.modelYear="";}await adapter.registerRider({...f,modelYear:f.modelYear||null,profilePhoto:f.profilePhoto});await loadProfile()});return}const pendingReferralCode=sessionStorage.getItem("speed_arrow_pending_referral_code")||String(u.userMetadata?.referral_code||"").trim().toUpperCase();const referralAppliedKey="speed_arrow_referral_applied_"+u.userId;if(pendingReferralCode&&localStorage.getItem(referralAppliedKey)!==pendingReferralCode){try{await adapter.applyMyRiderReferral(pendingReferralCode);localStorage.setItem(referralAppliedKey,pendingReferralCode);sessionStorage.removeItem("speed_arrow_pending_referral_code");toast("Código de referido aplicado correctamente.");}catch(err){toast("No se pudo aplicar el código de referido: "+err.message);}}try{referralDashboard=await adapter.getMyRiderReferralDashboard()}catch(err){console.warn("Referidos:",err.message);referralDashboard=null;}await loadOffers(false);renderPortal()}
const nav=[["home","⌂","Inicio"],["deliveries","▣","Entregas"],["earnings","$","Ganancias"],["account","◉","Perfil y ajustes"],["help","?","Ayuda"]];
function closeRiderDrawer(){const d=document.querySelector("#drawerBackdrop"),b=document.querySelector("#menuToggle");if(d)d.classList.remove("open");if(b)b.setAttribute("aria-expanded","false")}
function renderPortal(){const online=profile.availability_status==="available",approved=profile.onboarding_status==="approved";root.innerHTML='<div class="rider-app"><header class="rider-top"><button class="rider-menu-toggle" id="menuToggle" aria-label="Abrir menú" aria-expanded="false">☰</button><div class="rider-logo"><img class="rider-logo-lockup" src="assets/speed-arrow-logo.svg" alt="Speed Arrow · Logística profesional"></div><button class="rider-logout" id="logout">Salir</button></header><div class="rider-drawer-backdrop" id="drawerBackdrop"><aside class="rider-drawer"><div class="drawer-head"><b>MENÚ DEL REPARTIDOR</b><button id="closeDrawer" aria-label="Cerrar menú">×</button></div><div class="drawer-user"><span class="drawer-brand-mark" aria-hidden="true"><svg viewBox="0 0 56 42" role="img" aria-label="SPEED ARROW"><path class="arrow-tail" d="M3 13h17M8 21h12"/><path class="arrow-main" d="M15 29h27l-9-9m9 9-9 9M24 13h24l-8-8m8 8-8 8"/></svg></span><div><b>'+esc(profile.legal_name)+'</b><small>PORTAL SPEED ARROW</small></div></div><nav class="drawer-nav">'+nav.map(([id,ico,label])=>'<button class="'+(currentTab===id?"active":"") + '" data-tab="'+id+'"><span>'+ico+'</span>'+label+'</button>').join("")+'</nav><div class="drawer-foot">SPEED ARROW · LOGÍSTICA PROFESIONAL</div></aside></div><div class="rider-main">'+(currentTab==="home"?homeView(online,approved):currentTab==="deliveries"?deliveriesView():currentTab==="earnings"?earningsView():currentTab==="account"?accountView():helpView())+'</div></div>';if(currentTab==="home"&&!document.getElementById("saRiderMap")){const firstSection=root.querySelector(".rider-main > .section-title");const mapPanel=document.createElement("section");mapPanel.className="quick-panel sa-map-panel";mapPanel.innerHTML='<div class="section-title"><h2>Mapa de operación</h2><span>UBICACIÓN Y RUTA</span></div><div id="saRiderMap" class="sa-map"></div><p id="saRiderRouteMeta" class="muted">Preparando mapa y ubicación GPS…</p><p class="sa-map-privacy">Tu ubicación solo se comparte mientras estés conectado.</p>';if(firstSection)firstSection.before(mapPanel);else root.querySelector(".rider-main")?.append(mapPanel)}if(online&&approved)startGpsTracking();else stopGpsTracking();if(window.AndroidRider&&!nativeAvailabilitySynced){nativeAvailabilitySynced=true;try{window.AndroidRider.setAvailability(online&&approved)}catch(e){console.warn("SPEED ARROW Android availability restore:",e)}}syncOfferPolling();if(currentTab==="home")setTimeout(()=>{if(currentTab==="home")mountRiderMap({position:currentPosition,offers:pendingOffers,activeOrders:activeDeliveries});},120);if(currentTab==="help"&&!supportLoading){supportLoading=true;adapter.listRiderSupportTickets().then(data=>{supportTickets=data.tickets||[];supportLoading=false;if(currentTab==="help")renderPortal()}).catch(error=>{supportLoading=false;toast("No se pudieron cargar tus reportes: "+error.message)})}if(requestedOfferId||requestedOrderId)setTimeout(()=>{const target=requestedOfferId?root.querySelector('[data-offer-card="'+requestedOfferId+'"]'):root.querySelector('[data-delivery-card="'+requestedOrderId+'"]');if(target){target.scrollIntoView({behavior:"smooth",block:"center"});target.classList.add("requested-delivery-card");requestedOfferId="";requestedOrderId="";}},80);root.querySelectorAll("[data-tab]").forEach(b=>b.onclick=()=>{currentTab=b.dataset.tab;closeRiderDrawer();renderPortal()});const copyReferral=document.querySelector("#copyReferralCode");if(copyReferral)copyReferral.onclick=async()=>{if(!referralDashboard?.referral_code)return;try{await navigator.clipboard.writeText(referralDashboard.referral_code);toast("Código copiado. Compártelo con el nuevo repartidor.");}catch{toast("No se pudo copiar automáticamente; mantén presionado el código para copiarlo.");}};const refreshReferral=document.querySelector("#refreshReferralDashboard");if(refreshReferral)refreshReferral.onclick=async()=>{try{referralDashboard=await adapter.getMyRiderReferralDashboard();renderPortal();toast("Progreso de referidos actualizado.");}catch(err){toast(err.message)}};const menuToggle=document.querySelector("#menuToggle"),drawerBackdrop=document.querySelector("#drawerBackdrop"),closeDrawer=document.querySelector("#closeDrawer");if(menuToggle)menuToggle.onclick=()=>{drawerBackdrop.classList.add("open");menuToggle.setAttribute("aria-expanded","true")};if(closeDrawer)closeDrawer.onclick=closeRiderDrawer;if(drawerBackdrop)drawerBackdrop.onclick=e=>{if(e.target===drawerBackdrop)closeRiderDrawer()};document.querySelector("#logout").onclick=logout;const toggle=document.querySelector("#availabilityToggle");if(toggle)toggle.onclick=toggleAvailability;const refresh=document.querySelector("#refreshOffers");if(refresh)refresh.onclick=async()=>{await loadOffers(true);renderPortal()};const refreshFinance=document.querySelector("#refreshFinance");if(refreshFinance)refreshFinance.onclick=async()=>{await loadOffers(true);renderPortal();toast("Ganancias e historial actualizados.")};bindOfferActions();bindDeliveryActions();const supportForm=document.querySelector("#supportTicketForm");if(supportForm)supportForm.onsubmit=async e=>{e.preventDefault();const d=Object.fromEntries(new FormData(supportForm).entries()),button=supportForm.querySelector("button[type=submit]");try{button.disabled=true;button.textContent="ENVIANDO…";const result=await adapter.createRiderSupportTicket({category:d.category,subject:d.subject,description:d.description,deliveryOrderId:d.deliveryOrderId||null});supportTickets=(await adapter.listRiderSupportTickets()).tickets||[];renderPortal();toast("Reporte #"+result.ticket_number+" enviado a operaciones.");}catch(err){toast(err.message);button.disabled=false;button.textContent="Enviar reporte";}};root.querySelectorAll(".support-reply-form").forEach(form=>form.onsubmit=async e=>{e.preventDefault();const d=new FormData(form),message=String(d.get("message")||"").trim(),button=form.querySelector("button");try{button.disabled=true;await adapter.addRiderSupportMessage(form.dataset.ticket,message);supportTickets=(await adapter.listRiderSupportTickets()).tickets||[];renderPortal();toast("Respuesta enviada a operaciones.");}catch(err){toast(err.message);button.disabled=false;}});const refreshSupport=document.querySelector("#refreshSupportTickets");if(refreshSupport)refreshSupport.onclick=async()=>{try{supportLoading=true;renderPortal();supportTickets=(await adapter.listRiderSupportTickets()).tickets||[];supportLoading=false;renderPortal();}catch(err){supportLoading=false;toast(err.message);renderPortal();}};const notify=document.querySelector("#enableNotifications");if(notify)notify.onclick=enableNotifications;const vehicleTypeSelect=document.querySelector("#profileVehicleType");if(vehicleTypeSelect)vehicleTypeSelect.onchange=()=>{const box=document.querySelector("#vehicleDetailsFields");if(box)box.hidden=vehicleTypeSelect.value==="bicycle"};const profileForm=document.querySelector("#profileEditForm");if(profileForm)profileForm.onsubmit=async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(profileForm).entries());try{await adapter.updateMyRiderProfile({legalName:f.legalName,phone:f.phone,vehicleType:f.vehicleType,registrationNumber:f.registrationNumber,make:f.make,model:f.model,modelYear:f.modelYear||null});await loadProfile();toast("Perfil actualizado correctamente.")}catch(err){toast(err.message)}};const payout=document.querySelector("#payoutForm");if(payout)payout.onsubmit=async e=>{e.preventDefault();const d=Object.fromEntries(new FormData(payout).entries());try{await adapter.saveRiderPrivateDetails(d);toast("Datos bancarios guardados.");payout.reset()}catch(err){toast(err.message)}};const photoForm=document.querySelector("#profilePhotoForm");if(photoForm)photoForm.onsubmit=async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(photoForm).entries()),button=photoForm.querySelector("button[type=submit]"),status=document.querySelector("#profilePhotoStatus");try{if(!(f.profilePhoto instanceof File)||!f.profilePhoto.size)throw new Error("Selecciona una fotografía.");button.disabled=true;button.textContent="GUARDANDO…";await adapter.saveRiderPrivateDetails({profilePhoto:f.profilePhoto});await loadProfile();if(status)status.textContent="Fotografía guardada correctamente.";toast("Fotografía de perfil guardada.");photoForm.reset()}catch(err){if(status)status.textContent=err.message;toast(err.message)}finally{button.disabled=false;button.textContent="Guardar fotografía"}}}
function mapOfferSheet(){const o=pendingOffers[0],order=o?.order;if(!order)return '<div class="sa-map-sheet"><div class="sa-map-ready"><i></i><div><h3>Estás disponible</h3><p>Tu mapa está listo. Te avisaremos cuando recibas una nueva solicitud.</p></div></div></div>';return '<div class="sa-map-sheet"><div class="sa-map-sheet-head"><small>NUEVA SOLICITUD · '+esc(order.order_code||'SPEED ARROW')+'</small><b>● DISPONIBLE</b></div><h3>Entrega por aceptar</h3><p>Recoge en: '+esc(addressText(order.pickup_address))+'</p><p>Entrega en: '+esc(addressText(order.delivery_address))+'</p><div class="sa-map-order-meta"><span>⌖ <b id="saRouteDistance">— km</b></span><span>◷ <b id="saRouteDuration">— min</b></span></div><div class="sa-map-actions"><button class="sa-map-reject" data-response="reject" data-offer="'+esc(o.offer_id)+'">Rechazar</button><button class="sa-map-accept" data-response="accept" data-offer="'+esc(o.offer_id)+'">Aceptar pedido</button></div></div>'}
function homeView(online,approved){return '<section class="home-connect-bar"><button id="availabilityToggle" class="home-connect-btn '+(online?"is-online":"")+'" '+(!approved?"disabled":"")+'><span class="connection-indicator"></span>'+(online?"Desconectarme":"Conectarme")+'</button></section><section class="quick-panel sa-map-panel"><div class="section-title"><h2>Mapa de operación</h2><span>● EN VIVO</span></div><div id="saRiderMap" class="sa-map"></div><p id="saRiderRouteMeta">Esperando ubicación GPS y datos de ruta…</p><p class="sa-map-privacy">GPS activo solo mientras estés conectado</p></section><section class="quick-panel home-orders-panel"><div class="section-title"><h2>Pedidos</h2><button id="refreshOffers" class="outline-btn">Actualizar</button></div><div id="activeDeliveryList">'+activeDeliveriesMarkup()+'</div><div id="offerList">'+offersMarkup()+'</div></section>'}
function deliveriesView(){return '<div class="page-heading"><small>OPERACIÓN</small><h1>Mis entregas</h1><p>Solicitudes y servicios asignados a tu cuenta.</p></div><section class="quick-panel"><div class="section-title"><h2>Entregas asignadas</h2><button id="refreshOffers">Actualizar</button></div><div id="activeDeliveryList">'+activeDeliveriesMarkup()+'</div></section><section class="quick-panel"><div class="section-title"><h2>Solicitudes disponibles</h2><button id="refreshOffers">Actualizar</button></div><div id="offerList">'+offersMarkup()+'</div></section><section class="quick-panel"><h2>Historial de entregas</h2>'+completedHistoryMarkup()+'</section>'}
function activeDeliveriesMarkup(){if(!activeDeliveries.length)return '<div class="empty-state">No tienes entregas activas asignadas.</div>';return activeDeliveries.map(o=>{const goingToDrop=['picked_up','in_transit','at_delivery'].includes(o.status);const dest=goingToDrop?o.delivery_address:o.pickup_address;const label=goingToDrop?'Ir a entregar':'Ir a recoger';const lat=dest?.latitude??dest?.lat,lng=dest?.longitude??dest?.lng;const q=Number.isFinite(Number(lat))&&Number.isFinite(Number(lng))?Number(lat)+','+Number(lng):addressText(dest);const mode=profileVehicle?.vehicle_type==='bicycle'?'bicycling':'driving';const url='https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(q)+'&travelmode='+mode;const customerPay=o.customer_payment||o.source_order_snapshot?.customer_payment||{};const pickup=o.pickup_payment||o.source_order_snapshot?.pickup_payment||{};const expectedPay=Number(o.expected_compensation?.total_rider_pay_cents||0);const dueCents=Number(customerPay.amount_due_cents||0);const isCash=String(customerPay.method||'').toLowerCase()==='cash'&&customerPay.collect_at_delivery!==false;const finalLabel=dueCents>0&&isCash?'Cobrar '+money(dueCents)+' y finalizar entrega':'Confirmar entrega y finalizar';const steps={assigned:['accepted','Iniciar ruta al comercio'],accepted:['at_pickup','Confirmar llegada al comercio'],at_pickup:['picked_up','Confirmar pedido recogido'],picked_up:['in_transit','Iniciar ruta al cliente'],in_transit:['at_delivery','Confirmar llegada al cliente'],at_delivery:['delivered',finalLabel]};const step=steps[o.status];return '<article class="offer-card active-delivery-card" data-delivery-card="'+esc(o.id)+'"><div class="offer-head"><b>'+esc(o.merchant_name||'Comercio')+' · '+esc(o.order_code||o.id)+'</b><span class="status-chip on">'+esc(o.status||'ASIGNADO')+'</span></div><p><b>Recoger en '+esc(o.pickup_name||o.merchant_name||'comercio')+'</b><br>'+esc(addressText(o.pickup_address))+'</p><p><b>Entregar en</b><br>'+esc(addressText(o.delivery_address))+'</p><p><b>Cliente</b><br>'+esc(o.recipient_name||'—')+' · '+esc(o.recipient_phone||'—')+'</p>'+paymentDetailsMarkup(o)+(o.expected_compensation?.eligible===true?'<p><b>Tu ganancia estimada:</b> <strong>'+money(expectedPay)+'</strong></p>':'<p><b>Tu ganancia:</b> En cálculo; consulta operaciones si no aparece antes de iniciar.</p>')+'<p><b>Ruta Mapbox</b><br>'+(o.route_metric?esc((Number(o.route_metric.distance_meters)/1000).toFixed(2)+' km · '+Math.max(1,Math.round(Number(o.route_metric.duration_seconds)/60))+' min'):'Calculando ruta…')+'</p><a class="btn" href="'+esc(url)+'" target="_blank" rel="noopener">'+label+' en Google Maps</a>'+(step&&step[0]==="picked_up"&&isCash&&pickup.required===true&&pickup.status!=="confirmed"?'<button class="btn" data-confirm-pickup-payment="'+esc(o.id)+'">Confirmar que pagué '+money(Number(pickup.amount_due_cents||0))+' al restaurante</button>':step?'<button class="btn" data-advance-order="'+esc(o.id)+'" data-next-status="'+step[0]+'" data-collection-cents="'+(step[0]==='delivered'?dueCents:0)+'">'+step[1]+'</button>':'')+'</article>';}).join('')}
function offersMarkup(){if(!pendingOffers.length)return '<div class="empty-state"><span>▣</span><b>No hay pedidos pendientes</b><p>Cuando operaciones te asigne una entrega, aparecerá aquí.</p></div>';return pendingOffers.map(o=>{const order=o.order||{},metric=order.route_metric||null,comp=order.expected_compensation||o.candidate_snapshot?.expected_compensation||null;const distance=metric&&Number.isFinite(Number(metric.distance_meters))?(Number(metric.distance_meters)/1000).toFixed(2)+' km':null;const duration=metric&&Number.isFinite(Number(metric.duration_seconds))?Math.max(1,Math.round(Number(metric.duration_seconds)/60))+' min':null;const payout=comp?.eligible===true&&Number.isFinite(Number(comp.total_rider_pay_cents))?money(comp.total_rider_pay_cents):null;return '<article class="offer-card" data-offer-card="'+esc(o.offer_id)+'"><div class="offer-head"><b>'+esc(order.merchant_name||'Comercio')+' · '+esc(order.order_code||order.source_order_snapshot?.source_order_reference||o.order_id)+'</b><span class="status-chip on">NUEVA SOLICITUD</span></div><p><b>Recoger en '+esc(order.merchant_name||'comercio')+'</b><br>'+esc(addressText(order.pickup_address))+'</p><p><b>Entregar</b><br>'+esc(addressText(order.delivery_address))+'</p><div class="offer-route-summary"><p><b>Distancia de ruta:</b> '+(distance?esc(distance):'Pendiente de ruta validada')+(duration?' · '+esc(duration):'')+'</p><p><b>Pago estimado al repartidor:</b> '+(payout?'<strong>'+esc(payout)+'</strong>':'Aún no disponible; se mostrará cuando operaciones valide la ruta y el cálculo.')+'</p></div>'+paymentDetailsMarkup(order)+'<small>Expira: '+esc(new Date(o.expires_at).toLocaleString("es-MX"))+'</small><div class="offer-actions"><button data-response="accept" data-offer="'+esc(o.offer_id)+'">Aceptar pedido</button><button data-response="reject" data-offer="'+esc(o.offer_id)+'">Rechazar</button></div></article>'}).join("")}
function paymentDetailsMarkup(order){
 const snapshot=order?.source_order_snapshot||{};
 const rawPayment=order?.customer_payment||order?.payment_details||order?.payment||{};
 const p={...rawPayment,method:rawPayment.method||rawPayment.payment_method||snapshot.payment_method||snapshot.customer_payment_method||"",amount_due_cents:rawPayment.amount_due_cents??snapshot.customer_payment?.amount_due_cents??snapshot.customer_amount_due_cents??snapshot.amount_due_cents??null,currency:rawPayment.currency||snapshot.currency||order?.price_currency||"MXN",pay_at:rawPayment.pay_at||snapshot.customer_payment?.pay_at||snapshot.payment_collection||""};
 const pickup=order?.pickup_payment||snapshot.pickup_payment||{};
 const method=String(p.method||"").toLowerCase();
 const currency=String(p.currency||"MXN");
 const methodLabel=({cash:"Efectivo",card:"Tarjeta",online:"Pagado en línea",wallet:"Bono Market"})[method]||rawPayment.method_label||rawPayment.payment_method_label||snapshot.payment_method_label||(method&&method!=="unknown"?method:"Por confirmar");
 const pickupAmount=Number(pickup.amount_due_cents??snapshot.business_payment_amount_cents??snapshot.merchant_amount_due_cents??snapshot.amount_to_pay_merchant_cents??0);
 const merchantDue=Number(rawPayment.merchant_amount_due_cents??rawPayment.amount_to_pay_merchant_cents??snapshot.merchant_amount_due_cents??snapshot.amount_to_pay_merchant_cents??pickupAmount??0);
 const deliveryFee=Number(order?.price_total_cents??snapshot.delivery_fee_cents??snapshot.shipping_amount_cents??snapshot.delivery_amount_cents??0);
 const explicitDue=Number(p.amount_due_cents??rawPayment.amount_due??order?.amount_due_cents??0);
 const due=explicitDue>0?explicitDue:((merchantDue>0?merchantDue:pickupAmount)+Math.max(0,deliveryFee));
 const fmt=n=>new Intl.NumberFormat("es-MX",{style:"currency",currency}).format(Number(n||0)/100);
 const pickupRequired=pickup.required===true||pickupAmount>0;
 const pickedUp=["picked_up","in_transit","at_delivery","delivered"].includes(String(order?.status||""));
 const paid=pickup.status==="confirmed"||pickedUp;
 const rows=[];
 rows.push('<div class="payment-details"><p><b>Forma de pago del cliente:</b> '+esc(methodLabel)+'</p>');
 if(pickupRequired&&pickupAmount>0){
  rows.push('<p><b>Pago al restaurante:</b> '+fmt(pickupAmount)+'</p>');
  rows.push('<p><b>Estado del pago al restaurante:</b> '+(paid?'<span class="payment-ok">PAGADO</span>':'<span class="payment-warning">Pendiente de pago al recoger</span>')+'</p>');
 }else{
  rows.push('<p><b>Pago al restaurante:</b> <span class="payment-ok">No requiere pago al recoger</span></p>');
 }
 if(p.pay_at)rows.push('<p><b>Forma de cobro:</b> '+esc(p.pay_at)+'</p>');
 if(due>0)rows.push('<p><b>Total que debes cobrar al cliente:</b> <strong>'+fmt(due)+'</strong></p>');
 else rows.push('<p><b>Total que debes cobrar al cliente:</b> Importe pendiente de validar con el comercio.</p>');
 rows.push('</div>');
 return rows.join("");
}
function addressText(v){if(!v)return "Dirección por confirmar";if(typeof v==="string"){try{const parsed=JSON.parse(v);if(parsed&&typeof parsed==="object")return addressText(parsed)}catch{}return v}return [v.formatted_address,v.formatted,v.label,v.address_line,v.address,v.street,v.reference,v.city,v.state,v.country].filter(Boolean).join(", ")||"Dirección por confirmar"}
function money(cents){return new Intl.NumberFormat("es-MX",{style:"currency",currency:"MXN"}).format(Number(cents||0)/100)}
function completedHistoryMarkup(){const rows=financeData?.history||[];if(!rows.length)return '<div class="empty-state">Todavía no hay entregas en tu historial.</div>';return rows.map(o=>{const c=o.compensation||null;const status=o.status==="delivered"?"ENTREGADO":"CANCELADO";const payStatus=c?.settlement_status==="paid"?"PAGADO":c?.status==="approved"?"APROBADO · PENDIENTE DE LIQUIDACIÓN":c?.status==="pending_review"?"EN REVISIÓN":c?"REGISTRADO":"SIN LIQUIDACIÓN";return '<article class="offer-card"><div class="offer-head"><b>'+esc(o.order_code||o.id)+'</b><span class="status-chip '+(o.status==="delivered"?"on":"off")+'">'+status+'</span></div><small>'+esc(new Date(o.updated_at).toLocaleString("es-MX"))+'</small><p><b>Pago base:</b> '+(c?money(c.base_pay_cents):"Pendiente de cálculo")+'</p><p><b>Bono Market:</b> '+(c?money(c.market_bonus_cents):"Pendiente de cálculo")+'</p><p><b>Total que te corresponde:</b> <strong>'+(c?money(c.total_pay_cents):"Pendiente de cálculo")+'</strong></p><small>Liquidación: '+payStatus+'</small></article>'}).join("")}
function earningsView(){const d=referralDashboard||{},items=Array.isArray(d.referrals)?d.referrals:[],f=financeData||{};return '<div class="page-heading"><small>TUS INGRESOS</small><h1>Ganancias</h1><p>Ingresos registrados por tus entregas y referidos.</p></div><div class="metric-grid"><article class="earnings-total"><small>TOTAL REGISTRADO</small><b>'+money(f.total_cents)+'</b></article><article class="earnings-total"><small>EN REVISIÓN</small><b>'+money(f.pending_review_cents)+'</b></article><article class="earnings-total"><small>APROBADO · POR PAGAR</small><b>'+money(f.approved_unpaid_cents??f.approved_cents??0)+'</b></article><article class="earnings-total"><small>PAGADO</small><b>'+money(f.paid_cents)+'</b></article></div><section class="quick-panel"><div class="section-title"><h2>Movimientos de entregas</h2><button id="refreshFinance" class="outline-btn">Actualizar</button></div>'+completedHistoryMarkup()+'</section><section class="quick-panel"><div class="section-title"><h2>Programa de referidos</h2><span>INCENTIVO INTERNO</span></div><p class="muted">Invita a otros repartidores con tu código personal. Cuando completen 10 entregas, tu referido podrá pasar a revisión para el incentivo de $100 MXN.</p><div class="earnings-total" style="margin:12px 0;background:linear-gradient(135deg,#0d2a55,#14519a)"><small>TU CÓDIGO PERSONAL</small><b style="font-size:27px;letter-spacing:2px">'+esc(d.referral_code||"Cargando…")+'</b><button class="outline-btn" id="copyReferralCode" style="background:#fff">Copiar mi código</button></div><div class="metric-grid"><article><small>Invitados</small><b>'+Number(d.total_referred||0)+'</b></article><article><small>En progreso</small><b>'+Number(d.in_progress||0)+'</b></article><article><small>Calificados</small><b>'+Number(d.qualified||0)+'</b></article><article><small>Pagados</small><b>'+Number(d.paid||0)+'</b></article></div><div class="section-title"><h2>Progreso de tus referidos</h2><button id="refreshReferralDashboard">Actualizar</button></div>'+(items.length?items.map(x=>'<article class="offer-card"><div class="offer-head"><b>Repartidor invitado</b><span class="status-chip '+(x.status==="paid"?"on":"off")+'">'+esc(({registered:"REGISTRADO",active:"EN PROGRESO",qualified:"CALIFICADO",approved:"APROBADO",paid:"PAGADO",rejected:"NO APROBADO"})[x.status]||x.status)+'</span></div><p><b>'+Number(x.completed_deliveries||0)+' de '+Number(x.target||10)+' entregas completadas</b></p><small>'+Math.min(100,Number(x.progress_percent)||0)+'% · Incentivo potencial '+Number(x.reward_mxn||100).toFixed(2)+' MXN</small></article>').join(""):'<div class="empty-state">Aún no tienes repartidores registrados con tu código.</div>')+'</section>'}
function accountView(){return '<div class="page-heading"><small>PERFIL Y CONFIGURACIÓN</small><h1>Mi perfil</h1><p>Actualiza tus datos personales y el tipo de vehículo registrado.</p></div><section class="quick-panel" style="display:flex;align-items:center;gap:16px">' +(profile.profilePhotoUrl?'<img src="'+esc(profile.profilePhotoUrl)+'" alt="Fotografía de perfil" style="width:88px;height:88px;border-radius:50%;object-fit:cover;border:3px solid #dbeafe">':'<div aria-label="Sin fotografía" style="width:88px;height:88px;border-radius:50%;display:grid;place-items:center;background:#eaf2ff;color:#1556c8;font-size:24px;font-weight:800">SA</div>') + '<div><b>Fotografía del repartidor</b><p class="muted">' +(profile.profilePhotoUrl?'Tu fotografía actual.':'Aún no has agregado una fotografía.') + '</p></div></section><section class="quick-panel"><h2>Datos personales y vehículo</h2><form id="profileEditForm"><label>Nombre completo<input class="field" name="legalName" required minlength="3" value="'+esc(profile.legal_name||"")+'"></label><label>Teléfono<input class="field" name="phone" required inputmode="tel" value="'+esc(profile.phone||"")+'"></label><label>Tipo de vehículo<select class="field" name="vehicleType" id="profileVehicleType"><option value="bicycle" '+(profileVehicle?.vehicle_type==="bicycle"?"selected":"")+'>Bicicleta</option><option value="motorcycle" '+(profileVehicle?.vehicle_type==="motorcycle"?"selected":"")+'>Motocicleta</option><option value="car" '+(profileVehicle?.vehicle_type==="car"?"selected":"")+'>Automóvil</option></select></label><div id="vehicleDetailsFields" '+(profileVehicle?.vehicle_type==="bicycle"?'hidden':"")+'><label>Placa / identificación<input class="field" name="registrationNumber" value="'+esc(profileVehicle?.registration_number||"")+'"></label><label>Marca<input class="field" name="make" value="'+esc(profileVehicle?.make||"")+'"></label><label>Modelo<input class="field" name="model" value="'+esc(profileVehicle?.model||"")+'"></label><label>Año<input class="field" name="modelYear" type="number" min="1950" max="'+new Date().getFullYear()+'" value="'+esc(profileVehicle?.model_year||"")+'"></label></div><button class="btn" type="submit">Guardar cambios</button><p class="muted">Si eliges bicicleta, no solicitamos placa, marca, modelo ni documentos del vehículo. Los cambios no aprueban automáticamente tu expediente.</p></form></section><section class="quick-panel profile-list"><div><small>Estado de solicitud</small><b>'+esc(profile.onboarding_status)+'</b></div><div><small>Disponibilidad</small><b>'+esc(profile.availability_status)+'</b></div></section><section class="quick-panel"><h2>Datos para recibir pagos</h2><p class="muted">La CLABE se almacena de forma privada y solo tú y personal financiero autorizado pueden consultarla.</p><form id="payoutForm"><label>Banco<input class="field" name="bankName" required></label><label>Titular de la cuenta<input class="field" name="accountHolder" required></label><label>CLABE interbancaria (18 dígitos)<input class="field" name="clabe" inputmode="numeric" maxlength="18" pattern="[0-9]{18}" required></label><button class="btn" type="submit">Guardar datos bancarios</button></form></section><section class="quick-panel"><h2>Fotografía de perfil</h2><p class="muted">Puedes agregar o cambiar tu fotografía sin registrar datos bancarios. Formatos JPG, PNG o WEBP; máximo 5 MB.</p><form id="profilePhotoForm"><label>Seleccionar fotografía<input class="field" name="profilePhoto" type="file" accept="image/jpeg,image/png,image/webp" required></label><button class="btn" type="submit">Guardar fotografía</button><p class="muted" id="profilePhotoStatus"></p></form></section><section class="quick-panel"><h2>Notificaciones</h2><p class="muted">Es obligatorio activar Push en cada teléfono antes de conectarte. Así podrás recibir ofertas cuando la app esté en segundo plano.</p><button class="outline-btn" id="enableNotifications">Activar / reparar notificaciones</button></section>'}
function supportStatusLabel(status){return ({open:"Abierto",in_progress:"En atención",waiting_rider:"Esperando tu respuesta",resolved:"Resuelto",closed:"Cerrado"})[status]||status}
function supportCategoryLabel(category){return ({delivery:"Entrega",payment:"Pago o ganancias",app:"Aplicación",account:"Cuenta o perfil",safety:"Seguridad",other:"Otro"})[category]||category}
function helpView(){
 const rows=supportTickets.map(t=>'<article class="quick-panel" style="margin-top:12px"><div style="display:flex;justify-content:space-between;gap:10px;align-items:center"><b>Reporte #'+esc(t.ticket_number)+'</b><small>'+esc(supportStatusLabel(t.status))+'</small></div><h3 style="margin:8px 0 4px">'+esc(t.subject)+'</h3><p class="muted">'+esc(supportCategoryLabel(t.category))+' · '+esc(new Date(t.created_at).toLocaleString("es-MX"))+'</p><div style="background:#f3f7fc;border-radius:12px;padding:12px;margin:10px 0">'+(t.messages||[]).map(m=>'<p style="margin:5px 0"><b>'+(m.sender_role==="support"?"Operaciones":"Tú")+'</b><br>'+esc(m.message)+'</p>').join("")+'</div>'+(["resolved","closed"].includes(t.status)?"":'<form class="support-reply-form" data-ticket="'+esc(t.id)+'"><label>Responder<textarea name="message" minlength="1" maxlength="5000" required placeholder="Escribe información adicional…"></textarea></label><button class="outline-btn" type="submit">Enviar respuesta</button></form>')+'</article>').join("");
 return '<div class="page-heading"><small>ASISTENCIA</small><h1>Centro de ayuda</h1><p>Reporta un problema y da seguimiento desde esta pantalla.</p></div><section class="quick-panel"><h2>Crear reporte</h2><p class="muted">Operaciones recibirá tu reporte con un folio. No incluyas contraseñas ni datos bancarios completos.</p><form id="supportTicketForm"><label>Tipo de problema<select name="category" required><option value="delivery">Entrega</option><option value="payment">Pago o ganancias</option><option value="app">Aplicación o notificaciones</option><option value="account">Cuenta o perfil</option><option value="safety">Seguridad</option><option value="other">Otro</option></select></label><label>Asunto<input name="subject" minlength="4" maxlength="120" required placeholder="Ej. No puedo completar una entrega"></label><label>Descripción<textarea name="description" minlength="10" maxlength="5000" required placeholder="Explica qué ocurrió, cuándo y qué necesitas…"></textarea></label><label>Entrega relacionada (opcional)<select name="deliveryOrderId"><option value="">No aplica</option>'+activeDeliveries.map(o=>'<option value="'+esc(o.id)+'">'+esc(o.order_code||o.orderCode||"Entrega")+'</option>').join("")+'</select></label><button class="btn" type="submit">Enviar reporte</button></form></section><div class="section-title" style="margin-top:22px"><h2>Mis reportes</h2><button class="outline-btn" id="refreshSupportTickets" type="button">Actualizar</button></div>'+(supportLoading?'<div class="empty-state">Cargando reportes…</div>':rows||'<div class="empty-state">Todavía no has enviado reportes.</div>');
}

function stopGpsTracking(){if(gpsWatchId!==null&&navigator.geolocation){navigator.geolocation.clearWatch(gpsWatchId);gpsWatchId=null}}
async function publishGps(position){
 currentPosition={lat:position.coords.latitude,lng:position.coords.longitude};
 // Android usa RiderLocationService como emisor único; el portal solo actualiza el mapa.
 if(!window.AndroidRider){
  const now=Date.now();if(now-lastLocationSentAt>=10000){lastLocationSentAt=now;
   try{const c=config();const response=await fetch(c.url+'/functions/v1/rider-location',{method:'POST',headers:{apikey:c.anonKey,Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},body:JSON.stringify({latitude:currentPosition.lat,longitude:currentPosition.lng,accuracyMeters:position.coords.accuracy,headingDegrees:position.coords.heading,speedMetersPerSecond:position.coords.speed})});if(!response.ok){const t=await response.text();throw new Error(t.slice(0,160))}}catch(e){console.warn('GPS SPEED ARROW:',e.message)}
  }
 }
 if(currentTab==='home')mountRiderMap({position:currentPosition,offers:pendingOffers,activeOrders:activeDeliveries});
}
function startGpsTracking(){
 if(gpsWatchId!==null||!navigator.geolocation)return;
 gpsWatchId=navigator.geolocation.watchPosition(publishGps,e=>{toast(e.code===1?'Permite el acceso a ubicación para compartir tu posición.':'No se pudo obtener el GPS. Revisa la ubicación del dispositivo.')},{enableHighAccuracy:true,maximumAge:5000,timeout:15000});
}

function playOfferAlert(){
 try{if(navigator.vibrate)navigator.vibrate([220,100,220,100,320]);}catch{}
 try{const Audio=window.AudioContext||window.webkitAudioContext;if(Audio){audioContext=audioContext||new Audio();if(audioContext.state==="suspended")audioContext.resume();const oscillator=audioContext.createOscillator(),gain=audioContext.createGain();oscillator.type="sine";oscillator.frequency.setValueAtTime(880,audioContext.currentTime);oscillator.frequency.setValueAtTime(660,audioContext.currentTime+0.18);gain.gain.setValueAtTime(0.0001,audioContext.currentTime);gain.gain.exponentialRampToValueAtTime(0.18,audioContext.currentTime+0.03);gain.gain.exponentialRampToValueAtTime(0.0001,audioContext.currentTime+0.42);oscillator.connect(gain);gain.connect(audioContext.destination);oscillator.start();oscillator.stop(audioContext.currentTime+0.44);}}
 catch(e){console.warn("SPEED ARROW alert sound:",e)}
}
async function notifyNewOffer(offer){
 const order=offer?.order||{},code=order.order_code||offer.order_id||"Nueva entrega",merchant=order.merchant_name||"Comercio";
 playOfferAlert();
 try{if("speechSynthesis" in window){window.speechSynthesis.cancel();const u=new SpeechSynthesisUtterance("Nueva entrega para ti");u.lang="es-MX";u.rate=1;u.pitch=1.05;window.speechSynthesis.speak(u);}}catch(e){console.warn("SPEED ARROW voice:",e)}
 toast("Nueva entrega: "+merchant+" · "+code);
}
async function loadOffers(showError=true){if(offersLoading||!adapter)return;offersLoading=true;try{const r=await adapter.listMyPendingOffers();const nextOffers=Array.isArray(r.offers)?r.offers:[];const newOffer=nextOffers.find(o=>!seenOfferIds.has(o.offer_id));pendingOffers=nextOffers;activeDeliveries=Array.isArray(r.active_orders)?r.active_orders:[];financeData=r.finance||financeData;for(const offer of nextOffers)seenOfferIds.add(offer.offer_id);try{localStorage.setItem("speed_arrow_seen_offers",JSON.stringify([...seenOfferIds].slice(-100)))}catch{}offersInitialized=true;if(requestedOfferId&&nextOffers.some(o=>o.offer_id===requestedOfferId))currentTab="deliveries";if(requestedOrderId&&activeDeliveries.some(o=>o.id===requestedOrderId))currentTab="deliveries";if(newOffer){currentTab="deliveries";renderPortal();await notifyNewOffer(newOffer);}const box=document.querySelector("#offerList");if(box)box.innerHTML=offersMarkup();const activeBox=document.querySelector("#activeDeliveryList");if(activeBox)activeBox.innerHTML=activeDeliveriesMarkup();const sheet=document.querySelector(".sa-map-sheet");if(sheet){const holder=document.createElement("div");holder.innerHTML=mapOfferSheet();sheet.replaceWith(holder.firstElementChild)}bindOfferActions();bindDeliveryActions();if(currentTab==="home"&&document.getElementById("saRiderMap"))mountRiderMap({position:currentPosition,offers:pendingOffers,activeOrders:activeDeliveries});}catch(e){const message="No se pudieron consultar las entregas: "+(e?.message||String(e));const box=document.querySelector("#offerList");if(box){box.innerHTML='<div class="empty-state" role="alert"><b>Problema de conexión con despacho</b><p>'+esc(message)+'</p><p>La oferta no se considera recibida. Comprueba tu conexión o vuelve a actualizar.</p><button type="button" class="outline-btn" id="retryOfferInbox">Reintentar</button></div>';const retry=document.querySelector("#retryOfferInbox");if(retry)retry.onclick=()=>loadOffers(true)}if(showError)toast(message)}finally{offersLoading=false}}
function bindOfferActions(){root.querySelectorAll("[data-response]").forEach(b=>{b.onclick=()=>respond(b.dataset.offer,b.dataset.response)})}
function bindDeliveryActions(){root.querySelectorAll("[data-confirm-pickup-payment]").forEach(b=>{b.onclick=async()=>{if(b.disabled)return;if(!confirm("Confirma que entregaste el efectivo indicado al restaurante y recibiste el pedido. Esta acción quedará registrada."))return;b.disabled=true;try{await adapter.confirmPickupPayment(b.dataset.confirmPickupPayment);toast("Pago al restaurante registrado. Ahora puedes confirmar la recolección.");await loadOffers(false)}catch(e){b.disabled=false;toast(e.message)}}});root.querySelectorAll("[data-advance-order]").forEach(b=>{b.onclick=async()=>{if(b.disabled)return;const final=b.dataset.nextStatus==="delivered";const amountCents=Number(b.dataset.collectionCents||0);const confirmation=amountCents>0?"Confirma que recibiste del cliente "+money(amountCents)+" en efectivo. Al continuar se finalizará la entrega.":"Confirma que entregaste el pedido al cliente. Al continuar se finalizará la entrega.";if(final&&!confirm(confirmation))return;b.disabled=true;try{await adapter.advanceMyDeliveryStatus(b.dataset.advanceOrder,b.dataset.nextStatus,final?{cashCollected:true,amountCents}:null);toast(final?(amountCents>0?"Cobro confirmado y entrega finalizada.":"Entrega finalizada."):"Seguimiento actualizado.");await loadOffers(false);if(currentTab!=="home")renderPortal()}catch(e){b.disabled=false;toast(e.message)}}})}
function stopOfferPolling(){if(offerPollTimer!==null){clearInterval(offerPollTimer);offerPollTimer=null}}
function syncOfferPolling(){const active=profile?.availability_status==="available"&&profile?.onboarding_status==="approved";if(!active){stopOfferPolling();return}if(offerPollTimer===null)offerPollTimer=setInterval(()=>{if(!document.hidden)loadOffers(false)},2500)}
async function ensureNativeLocationPermission(){if(!window.AndroidRider)return true;return await new Promise(resolve=>{let settled=false;window.__saNativeLocationReady=ok=>{if(settled)return;settled=true;resolve(!!ok)};try{window.AndroidRider.ensureLocation()}catch(e){settled=true;resolve(false)}setTimeout(()=>{if(!settled){settled=true;resolve(false)}},30000)})}
async function toggleAvailability(){const b=document.querySelector("#availabilityToggle");if(!b||busy)return;busy=true;b.disabled=true;b.textContent="ACTUALIZANDO…";try{const next=profile.availability_status==="available"?"offline":"available";if(next==="available"){const locationReady=await ensureNativeLocationPermission();if(!locationReady)throw new Error("Necesitas permitir la ubicación para conectarte y compartir tu ruta.");const pushReady=await enableNotifications();if(!pushReady)throw new Error("No puedes conectarte todavía: activa las notificaciones Push en este dispositivo para recibir ofertas en segundo plano.");}let r;try{r=await adapter.setRiderAvailability(next)}catch(error){if(/401|invalid jwt|jwt expired/i.test(String(error?.message||error))&&await refreshRiderSession(true)){r=await adapter.setRiderAvailability(next)}else{throw error}}profile.availability_status=r.rider.availability_status;try{if(window.AndroidRider)window.AndroidRider.setAvailability(next==="available")}catch(e){console.warn("SPEED ARROW Android location:",e)}toast(next==="available"?"Ya estás conectado y las notificaciones están listas.":"Te desconectaste correctamente.");renderPortal()}catch(e){b.disabled=false;b.textContent=profile.availability_status==="available"?"Desconectarme":"Conectarme";toast(e.message)}finally{busy=false}}
async function respond(id,response){try{await adapter.respondToOffer({offerId:id,response,reason:"Respuesta desde portal SPEED ARROW"});toast(response==="accept"?"Entrega aceptada.":"Oferta rechazada.");await loadOffers(false);renderPortal()}catch(e){toast(e.message)}}
async function enableNotifications(){
 try{
  if(!accessToken)throw new Error("Inicia sesión para registrar este dispositivo.");
  if(window.AndroidRider){
   const ready=await new Promise(resolve=>{let settled=false;window.__saNativePushReady=(ok,reason)=>{if(settled)return;settled=true;resolve({ok:!!ok,reason:reason||""})};window.AndroidRider.ensurePush();setTimeout(()=>{if(!settled){settled=true;resolve(false)}},20000)});
   if(!ready.ok)throw new Error(ready.reason||"No se pudo registrar FCM. Revisa los permisos de notificaciones e inténtalo de nuevo.");
   toast("Notificaciones del teléfono activadas.");
   return true;
  }
  if(!("serviceWorker" in navigator)||!("PushManager" in window)||!("Notification" in window))throw new Error("Este navegador no admite notificaciones Push. Usa Chrome actualizado e instala SPEED ARROW.");
  const keyResponse=await fetch(SUPABASE_URL+"/rest/v1/rpc/speed_arrow_get_vapid_public_key",{
   method:"POST",headers:{apikey:SUPABASE_PUBLIC_KEY,Authorization:"Bearer "+accessToken,"Content-Type":"application/json"},body:"{}"
  });
  if(!keyResponse.ok)throw new Error("No se pudo consultar la clave pública de notificaciones.");
  const vapidPublicKey=await keyResponse.json();
  if(typeof vapidPublicKey!=="string"||!vapidPublicKey)throw new Error("Operaciones aún debe configurar las claves Web Push de SPEED ARROW.");
  const pushClient={
   auth:{getSession:async()=>({data:{session:accessToken?{access_token:accessToken}:null}})},
   functions:{invoke:async(name,{body})=>{
    const response=await fetch(SUPABASE_URL+"/functions/v1/"+encodeURIComponent(name),{
     method:"POST",headers:{apikey:SUPABASE_PUBLIC_KEY,Authorization:"Bearer "+accessToken,"Content-Type":"application/json"},body:JSON.stringify(body)
    });
    const data=await response.json().catch(()=>null);
    return {data,error:response.ok?null:new Error(data?.error||("HTTP "+response.status))};
   }}
  };
  await enableDeliveryPush({supabase:pushClient,vapidPublicKey});
  playOfferAlert();if(navigator.vibrate)navigator.vibrate(180);
  toast("Notificaciones Push activadas y dispositivo registrado.");
  return true;
 }catch(e){toast("No se pudieron activar las notificaciones: "+e.message);return false}
}
function toast(t){const el=document.querySelector("#toast");if(!el)return;clearTimeout(toastTimer);el.textContent=t;el.classList.add("visible");toastTimer=setTimeout(()=>{el.textContent="";el.classList.remove("visible")},3200)}
async function logout(){let serverError=null;try{if(profile?.availability_status==="available"&&adapter){try{let result;try{result=await adapter.setRiderAvailability("offline")}catch(error){if(/401|invalid jwt|jwt expired/i.test(String(error?.message||error))&&await refreshRiderSession(true)){result=await adapter.setRiderAvailability("offline")}else{throw error}}profile.availability_status=result.rider.availability_status}catch(error){serverError=error}}}finally{stopGpsTracking();stopOfferPolling();try{if(window.AndroidRider)window.AndroidRider.setAvailability(false)}catch(e){console.warn("SPEED ARROW Android availability:",e)}clearRiderSession();profile=null;pendingOffers=[];activeDeliveries=[];adapter=null;showLogin();if(serverError)toast("Sesión cerrada en este dispositivo. El servidor no confirmó la desconexión ("+serverError.message+"). Operaciones debe verificar tu disponibilidad.")}}
function showRiderPasswordRecovery(prefill=""){
 const c=config();
 root.innerHTML='<div class="rider-card"><h2>Recuperar contraseña</h2><p class="muted">Escribe el correo de tu cuenta SPEED ARROW. Recibirás un enlace para crear una contraseña nueva.</p><form id="riderRecoveryForm"><label for="riderRecoveryEmail">Correo electrónico</label><input class="field" id="riderRecoveryEmail" type="email" required autocomplete="email"><button class="btn" type="submit">Enviar enlace</button><p id="riderRecoveryStatus" class="muted" role="status"></p><button class="text-link" id="riderRecoveryBack" type="button">Volver al acceso</button></form></div>';
 document.querySelector("#riderRecoveryEmail").value=prefill;
 document.querySelector("#riderRecoveryBack").onclick=showLogin;
 document.querySelector("#riderRecoveryForm").onsubmit=async e=>{e.preventDefault();const button=e.currentTarget.querySelector('button[type="submit"]'),status=document.querySelector("#riderRecoveryStatus");button.disabled=true;button.textContent="Enviando…";try{const response=await fetch(c.url+"/auth/v1/recover?redirect_to="+encodeURIComponent(location.origin+location.pathname),{method:"POST",headers:{apikey:c.anonKey,"Content-Type":"application/json"},body:JSON.stringify({email:document.querySelector("#riderRecoveryEmail").value.trim()})});if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.msg||body.message||body.error_description||"No se pudo enviar el enlace.");}status.textContent="Si el correo corresponde a una cuenta, recibirás el enlace. Revisa también Spam.";}catch(err){status.textContent=err.message;}finally{button.disabled=false;button.textContent="Enviar enlace";}};
}
function showRiderNewPassword(recoveryToken){
 root.innerHTML='<div class="rider-card"><h2>Crear nueva contraseña</h2><form id="riderNewPasswordForm"><label for="riderNewPassword">Nueva contraseña (mínimo 8 caracteres)</label><input class="field" id="riderNewPassword" type="password" minlength="8" required autocomplete="new-password"><label for="riderConfirmPassword">Confirmar contraseña</label><input class="field" id="riderConfirmPassword" type="password" minlength="8" required autocomplete="new-password"><button class="btn" type="submit">Guardar contraseña</button><p id="riderNewPasswordStatus" class="muted" role="status"></p></form></div>';
 document.querySelector("#riderNewPasswordForm").onsubmit=async e=>{e.preventDefault();const password=document.querySelector("#riderNewPassword").value,confirm=document.querySelector("#riderConfirmPassword").value,status=document.querySelector("#riderNewPasswordStatus"),button=e.currentTarget.querySelector('button[type="submit"]');if(password.length<8||password!==confirm){status.textContent=password.length<8?"La contraseña debe tener al menos 8 caracteres.":"Las contraseñas no coinciden.";return;}button.disabled=true;button.textContent="Guardando…";try{const c=config(),response=await fetch(c.url+"/auth/v1/user",{method:"PUT",headers:{apikey:c.anonKey,Authorization:"Bearer "+recoveryToken,"Content-Type":"application/json"},body:JSON.stringify({password})});if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.msg||body.message||body.error_description||"No se pudo actualizar la contraseña.");}clearRiderSession();history.replaceState(null,"",location.pathname);status.textContent="Contraseña actualizada. Ya puedes iniciar sesión.";const back=document.createElement("button");back.type="button";back.className="btn";back.textContent="Volver al acceso";back.onclick=showLogin;e.currentTarget.append(back);button.remove();}catch(err){status.textContent=err.message;button.disabled=false;button.textContent="Guardar contraseña";}};
}
function ensureRiderAuthAdapter(){if(!adapter)adapter=createDeliverySupabaseAdapter({config:config(),accessToken});return adapter}
function showLogin(){ensureRiderAuthAdapter();form("Acceso de repartidor","Ingresa con el correo y contraseña de tu cuenta SPEED ARROW.",[{name:"email",label:"Correo electrónico",type:"email",required:true},{name:"password",label:"Contraseña",type:"password",required:true}],async f=>{const auth=ensureRiderAuthAdapter();const s=await auth.signIn(f);persistRiderSession(s);await loadProfile()},'<section class="rider-signup-entry" aria-label="Registro de nuevo repartidor" style="margin-top:18px;padding:18px;border:1px solid #b9d8f5;border-radius:18px;background:linear-gradient(145deg,#f3f8ff,#eaf4ff);text-align:center"><div style="font-size:11px;font-weight:800;letter-spacing:1.4px;color:#3470b8">¿NUEVO EN SPEED ARROW?</div><h3 style="margin:7px 0 5px;color:#102b4d;font-size:18px">Comienza a repartir con nosotros</h3><p style="margin:0 0 13px;color:#60758f;font-size:13px;line-height:1.45">Crea tu cuenta y envía tu solicitud desde esta aplicación.</p><button type="button" id="goSignup" class="btn" style="width:100%;min-height:48px;border:0;border-radius:13px;background:linear-gradient(100deg,#1556c8,#287df4);color:#fff;font-weight:800">Crear cuenta de repartidor</button></section>');document.querySelector("#goSignup").onclick=showSignup;const forgot=document.createElement("button");forgot.type="button";forgot.className="text-link";forgot.textContent="¿Olvidaste tu contraseña?";forgot.style.cssText="display:block;margin:14px 0 0";forgot.onclick=()=>showRiderPasswordRecovery(document.querySelector('#riderForm input[name="email"]')?.value||"");document.querySelector("#goSignup").parentElement?.before(forgot);
 const install=document.createElement("section");
 install.className="rider-card";
 install.style.cssText="margin-top:14px;padding:18px;border:1px solid #dce7f5;background:linear-gradient(135deg,#ffffff,#eef6ff)";
 install.innerHTML='<div style="display:flex;align-items:center;gap:12px"><div style="width:44px;height:44px;border-radius:13px;background:#e2f5fb;color:#087ba5;display:grid;place-items:center;font-size:24px">↓</div><div style="flex:1"><b style="display:block;color:#142b4b;font-size:14px">Lleva SPEED ARROW en tu teléfono</b><small style="display:block;color:#71839c;margin-top:4px;font-size:11px">Instala la app para acceder más rápido a tus entregas.</small></div></div><button id="installRiderApp" class="btn" type="button" style="width:100%;margin-top:14px;min-height:46px;background:linear-gradient(100deg,#1556c8,#287df4)">Descargar app</button><p id="installRiderHint" class="muted" style="margin:9px 0 0;text-align:center">Instalación directa desde esta pantalla cuando tu navegador sea compatible.</p>';
 root.querySelector(".rider-card")?.after(install);
 const installButton=document.querySelector("#installRiderApp"),hint=document.querySelector("#installRiderHint");
 const standalone=window.matchMedia("(display-mode: standalone)").matches||window.navigator.standalone===true;
 if(standalone){installButton.textContent="App instalada";installButton.disabled=true;hint.textContent="SPEED ARROW ya está instalada en este dispositivo.";}
 else if(deferredInstallPrompt){installButton.dataset.ready="1";}
 installButton.onclick=async()=>{
  if(deferredInstallPrompt){
   const promptEvent=deferredInstallPrompt;deferredInstallPrompt=null;
   try{await promptEvent.prompt();const choice=await promptEvent.userChoice;if(choice?.outcome==="accepted"){installButton.textContent="Instalando…";hint.textContent="Confirma la instalación en la ventana del navegador.";}else{installButton.textContent="Descargar app";hint.textContent="Puedes instalarla cuando estés listo.";} }
   catch(error){console.warn("Instalación SPEED ARROW:",error);hint.textContent="No se pudo abrir la instalación. Actualiza Chrome e inténtalo de nuevo.";}
  }else{
   hint.textContent=/iphone|ipad|ipod/i.test(navigator.userAgent)?"En Safari, pulsa Compartir y selecciona Añadir a pantalla de inicio.":"Tu navegador aún no ofrece instalación directa. Abre este portal en Chrome actualizado e inténtalo de nuevo.";
  }
 };
}
function showSignup(){ensureRiderAuthAdapter();form("Registro de repartidor","Crea tu cuenta y envía tu solicitud a SPEED ARROW. Los datos bancarios y la fotografía puedes agregarlos después desde tu perfil.",[{name:"legalName",label:"Nombre completo",required:true},{name:"phone",label:"Teléfono",required:true},{name:"email",label:"Correo electrónico",type:"email",required:true},{name:"password",label:"Contraseña (mínimo 8 caracteres)",type:"password",required:true},{name:"vehicleType",label:"Vehículo",options:[["motorcycle","Motocicleta"],["car","Automóvil"],["bicycle","Bicicleta"]],required:true},{name:"registrationNumber",label:"Placa / identificación"},{name:"make",label:"Marca"},{name:"model",label:"Modelo"},{name:"modelYear",label:"Año",type:"number"},{name:"bankName",label:"Banco (opcional)"},{name:"accountHolder",label:"Titular de la cuenta (opcional)"},{name:"clabe",label:"CLABE interbancaria (opcional)",hint:"Puedes agregarla después desde tu perfil."},{name:"profilePhoto",label:"Foto de perfil (opcional; máximo 5 MB)",type:"file",accept:"image/jpeg,image/png,image/webp"},{name:"referralCode",label:"Código de referido (opcional)"}],async f=>{const submitButton=document.querySelector("#riderForm button[type=submit]");if(submitButton){submitButton.disabled=true;submitButton.textContent="ENVIANDO SOLICITUD…";}try{if(f.password.length<8)throw new Error("La contraseña debe tener al menos 8 caracteres.");if(f.phone.replace(/\D/g,"").length<10)throw new Error("Captura un teléfono válido de al menos 10 dígitos.");const bankStarted=!!(String(f.bankName||"").trim()||String(f.accountHolder||"").trim()||String(f.clabe||"").trim());f.clabe=String(f.clabe||"").replace(/\D/g,"");if(bankStarted&&(!String(f.bankName||"").trim()||!String(f.accountHolder||"").trim()||!/^\d{18}$/.test(f.clabe)))throw new Error("Si deseas registrar tus datos bancarios ahora, completa banco, titular y CLABE de 18 dígitos. Puedes agregarlos después.");if(f.profilePhoto&&f.profilePhoto.size>5*1024*1024)throw new Error("La fotografía no debe superar 5 MB.");if(["motorcycle","car"].includes(f.vehicleType)&&(!String(f.registrationNumber||"").trim()||String(f.registrationNumber).trim().length<4||!String(f.make||"").trim()||!String(f.model||"").trim()))throw new Error("Para motocicleta o automóvil captura una placa válida, marca y modelo.");if(f.vehicleType==="bicycle"){f.registrationNumber="";f.make="";f.model="";f.modelYear="";}if(String(f.referralCode||"").trim()){await adapter.validateRiderReferralCode(f.referralCode);sessionStorage.setItem("speed_arrow_pending_referral_code",String(f.referralCode).trim().toUpperCase());}const result=await adapter.signUpRiderAccount({...f,profilePhoto:f.profilePhoto,referralCode:f.referralCode,emailRedirectTo:window.AndroidRider?"speedarrow://auth/callback":location.origin+"/rider.html"});if(result.confirmationRequired){notice("Cuenta creada. Confirma tu correo. Tus datos personales, vehículo y código de referido quedaron asociados de forma segura a tu cuenta; al iniciar sesión se completará tu solicitud automáticamente.");return}persistRiderSession(result);await loadProfile()}catch(error){throw error}finally{const button=document.querySelector("#riderForm button[type=submit]");if(button){button.disabled=false;button.textContent="Enviar solicitud";}}},'<p class="muted">¿Ya tienes cuenta? <button type="button" id="backLogin" class="text-link">Volver al acceso</button></p>');document.querySelector("#backLogin").onclick=showLogin}
function showSessionRecovery(message="No se pudo validar la sesión por un problema de conexión. Tus credenciales siguen guardadas."){
 root.innerHTML='<div class="rider-card"><h2>SESIÓN CONSERVADA</h2><p class="muted" id="sessionRecoveryMessage">'+esc(message)+'</p><button class="btn" id="retryRiderSession" type="button">Reintentar sesión</button><p class="muted" style="margin-top:12px">La sesión no se cerrará automáticamente. Solo se eliminará si eliges Cerrar sesión.</p><button class="text-link" id="manualRiderLogout" type="button">Cerrar sesión</button></div>';
 document.querySelector("#retryRiderSession").onclick=async()=>{
  const button=document.querySelector("#retryRiderSession"),label=document.querySelector("#sessionRecoveryMessage");
  button.disabled=true;button.textContent="Reintentando…";
  try{
   if(localStorage.getItem("speed_arrow_rider_refresh_token"))await refreshRiderSession(true);
   else if(!accessToken)throw new Error("No hay credenciales de sesión guardadas. Debes iniciar sesión nuevamente.");
   else adapter=createDeliverySupabaseAdapter({config:config(),accessToken});
   await loadProfile();scheduleSessionRefresh();
  }catch(e){label.textContent="No se pudo recuperar la sesión: "+e.message+" Tus credenciales no se borraron. Puedes volver a intentarlo.";button.disabled=false;button.textContent="Reintentar sesión";}
 };
 document.querySelector("#manualRiderLogout").onclick=logout;
}
async function init(){
 if(new URLSearchParams(location.search).has("offer"))currentTab="deliveries";
 const c=config();
 if(!c.url||!c.anonKey){notice("No se encontró la configuración pública de Supabase.");return}
 const hash=new URLSearchParams(location.hash.slice(1));
 const token=hash.get("access_token"),hashRefresh=hash.get("refresh_token"),authType=hash.get("type");
 if(token&&authType==="recovery"){history.replaceState(null,"",location.pathname);showRiderNewPassword(token);return;}
 if(token){
  persistRiderSession({accessToken:token,refreshToken:hashRefresh,expiresAt:hash.get("expires_at")||null});
  history.replaceState(null,"",location.pathname);
 }
 const hasRefreshToken=!!localStorage.getItem("speed_arrow_rider_refresh_token");
 if(accessToken)adapter=createDeliverySupabaseAdapter({config:c,accessToken});
 // A transient refresh failure must not hide a still-valid access token or force
 // the rider into a recovery screen. Try the restored access token first.
 if(accessToken){
  if(hasRefreshToken){
   // Do not rotate a still-valid session on every cold start. Refresh only
   // when it is near expiry; if the API returns 401, the recovery path below
   // performs a forced refresh once.
   try{await refreshRiderSession(false)}
   catch(refreshError){console.warn("Renovación preventiva SPEED ARROW; se probará el token conservado:",refreshError.message)}
  }
  try{await loadProfile();scheduleSessionRefresh();return}
  catch(loadError){
   try{
    if(hasRefreshToken&&await refreshRiderSession(true)){await loadProfile();scheduleSessionRefresh();return}
   }catch(refreshError){console.warn("Recuperación de sesión SPEED ARROW:",refreshError.message)}
   showSessionRecovery("No se pudo validar tu cuenta: "+loadError.message+". Tus credenciales se conservaron; comprueba la conexión e inténtalo de nuevo.");
   return;
  }
 }
 if(hasRefreshToken){
  try{await refreshRiderSession(true);await loadProfile();scheduleSessionRefresh();return}
  catch(e){showSessionRecovery("No se pudo renovar la sesión: "+e.message+". Las credenciales se conservaron. Comprueba la conexión e inténtalo de nuevo.");return}
 }
 adapter=createDeliverySupabaseAdapter({config:c,accessToken});
 showLogin();
}
if("serviceWorker" in navigator)navigator.serviceWorker.addEventListener("message",event=>{if(["SPEED_ARROW_OPEN_OFFER","SPEED_ARROW_PUSH_RECEIVED"].includes(event.data?.type)){const data=event.data.data||{};requestedOfferId=String(data.offerId||requestedOfferId||"");requestedOrderId=String(data.orderId||requestedOrderId||"");currentTab="deliveries";if(adapter&&profile)loadOffers(false).then(()=>renderPortal());}});
let saConnectivityState = navigator.onLine ? 'online' : 'offline';
let saLastConnectivityAlertAt = 0;
async function saConnectivityAlert(state){
 if(!profile || profile.availability_status!=='available')return;
 const now=Date.now();
 if(now-saLastConnectivityAlertAt<15000)return;
 saLastConnectivityAlertAt=now;
 const title=state==='offline'?'SPEED ARROW: conexión interrumpida':'SPEED ARROW: conexión recuperada';
 const body=state==='offline'
  ?'No se detecta Internet. No cierres sesión. Recupera la conexión para recibir y sincronizar solicitudes.'
  :'Ya hay conexión. Estamos sincronizando tus solicitudes pendientes.';
 toast(body);
 try{
  if('Notification' in window && Notification.permission==='granted' && 'serviceWorker' in navigator){
   const registration=await navigator.serviceWorker.ready;
   await registration.showNotification(title,{body,tag:'speed-arrow-connectivity',renotify:true,requireInteraction:true,icon:'./assets/icon-192.png',badge:'./assets/badge.svg',data:{type:'connectivity',state}});
  }
 }catch(error){console.warn('Aviso de conexión SPEED ARROW:',error?.message||error)}
}
window.addEventListener('offline',()=>{saConnectivityState='offline';saConnectivityAlert('offline')});
window.addEventListener('online',async()=>{
 const wasOffline=saConnectivityState==='offline';
 saConnectivityState='online';
 if(wasOffline && profile?.availability_status==='available'){
  await saConnectivityAlert('online');
  await loadOffers(false);
 }
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&adapter&&profile?.availability_status==='available'){if(!navigator.onLine){saConnectivityState='offline';saConnectivityAlert('offline')}else{saConnectivityState='online';loadOffers(false)}}});
window.addEventListener('focus',()=>{if(adapter&&profile?.availability_status==='available'&&navigator.onLine)loadOffers(false)});
if(nativeRestoreReady)startPortalInit();
