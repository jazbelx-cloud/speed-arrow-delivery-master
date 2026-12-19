/* SPEED ARROW merchant portal. API is intentionally fail-closed until the
   authenticated portal Edge Function is deployed and configured. */
const API = "https://vznwhugakgeqxruhjldn.supabase.co/functions/v1/speed-arrow-merchant-portal";
const $ = (id) => document.getElementById(id);
let sessionToken = sessionStorage.getItem("sa_portal_session") || "";
let quote = null;
async function call(action, payload = {}) {
  const response = await fetch(API, {method:"POST",headers:{"Content-Type":"application/json",...(sessionToken?{Authorization:"Bearer "+sessionToken}:{})},body:JSON.stringify({action,...payload})});
  const data = await response.json().catch(()=>({error:"Respuesta inválida del servidor"}));
  if(!response.ok) throw new Error(data.error || "No fue posible completar la solicitud");
  return data;
}
function money(cents,currency="MXN"){return new Intl.NumberFormat("es-MX",{style:"currency",currency}).format(Number(cents||0)/100)}
function showError(id,error){$(id).textContent=error?.message||String(error)}
async function loadDashboard(){const data=await call("dashboard");$("merchantName").textContent=data.merchant_name||"tu negocio";const orders=data.orders||[];$("totalCount").textContent=orders.length;$("activeCount").textContent=orders.filter(o=>!["delivered","cancelled"].includes(o.status)).length;$("doneCount").textContent=orders.filter(o=>o.status==="delivered").length;$("ordersList").innerHTML=orders.length?orders.map(o=>{const el=document.createElement("article");el.className="order";const title=document.createElement("b");title.textContent=o.order_code||"Envío";const detail=document.createElement("small");detail.textContent=(o.status_label||o.status||"En proceso")+" · "+(o.destination||"Destino registrado");el.append(title,detail);return el.outerHTML}).join(""):'<p class="muted">Aún no tienes solicitudes de envío.</p>'}
function enter(){ $("loginView").hidden=true;$("appView").hidden=false;loadDashboard().catch(e=>{showError("deliveryError",e);logout()})}
function logout(){sessionToken="";sessionStorage.removeItem("sa_portal_session");$("appView").hidden=true;$("loginView").hidden=false}
$("loginForm").addEventListener("submit",async e=>{e.preventDefault();$("loginError").textContent="";try{const data=await call("login",{phone:$("phone").value.trim(),pin:$("pin").value});sessionToken=data.session_token;sessionStorage.setItem("sa_portal_session",sessionToken);enter()}catch(err){showError("loginError",err)}});
$("quoteBtn").addEventListener("click",async()=>{quote=null;$("quoteBox").hidden=true;$("deliveryError").textContent="";try{const data=await call("quote",{destination:$("destination").value.trim(),distance_km:Number($("distance").value),urgency:$("urgency").value});quote=data.quote;$("quoteAmount").textContent=money(quote.total_cents,quote.currency||"MXN");$("quoteDetail").textContent="Cotización temporal. La ruta y el importe se validan nuevamente al confirmar.";$("quoteBox").hidden=false}catch(err){showError("deliveryError",err)}});
$("deliveryForm").addEventListener("submit",async e=>{e.preventDefault();if(!quote){showError("deliveryError","Primero calcula la cotización.");return}try{const result=await call("create_order",{quote_id:quote.id,recipient_name:$("recipient").value.trim(),recipient_phone:$("recipientPhone").value.trim(),destination:$("destination").value.trim(),cargo_description:$("cargo").value.trim()});quote=null;$("quoteBox").hidden=true;$("deliveryForm").reset();$("deliveryError").textContent="Solicitud recibida: "+(result.order_code||"envío registrado");await loadDashboard()}catch(err){showError("deliveryError",err)}});
$("refreshBtn").addEventListener("click",()=>loadDashboard().catch(e=>showError("deliveryError",e)));
$("logoutBtn").addEventListener("click",logout);
if(sessionToken)enter();