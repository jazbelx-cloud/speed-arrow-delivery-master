import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json({error:"Método no permitido"},405);
 const url=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY"),service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),auth=req.headers.get("Authorization");
 if(!url||!anon||!service)return json({error:"Configuración del servidor incompleta"},500);
 if(!auth?.startsWith("Bearer "))return json({error:"Sesión requerida"},401);
 const userClient=createClient(url,anon,{global:{headers:{Authorization:auth}},auth:{persistSession:false,autoRefreshToken:false}});
 const {data:{user},error:authError}=await userClient.auth.getUser();
 if(authError||!user)return json({error:"Sesión inválida"},401);
 let body:any;try{body=await req.json()}catch{return json({error:"JSON inválido"},400)}
 const admin=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 if(body.action==="availability"){
  if(!["available","offline"].includes(body.status))return json({error:"Estado solicitado no válido"},400);
  const {data:rider,error}=await admin.from("riders").select("id,onboarding_status,availability_status").eq("user_id",user.id).maybeSingle();
  if(error)return json({error:error.message},500);
  if(!rider)return json({error:"No existe un perfil de repartidor para esta cuenta"},403);
  if(rider.onboarding_status!=="approved")return json({error:"Tu cuenta aún no está aprobada"},403);
  if(body.status==="available"){
   const [{count:pushCount,error:pushError},{count:fcmCount,error:fcmError}]=await Promise.all([
    admin.from("delivery_push_subscriptions").select("id",{count:"exact",head:true}).eq("user_id",user.id).eq("active",true),
    admin.from("delivery_fcm_tokens").select("id",{count:"exact",head:true}).eq("user_id",user.id).eq("active",true)
   ]);
   if(pushError||fcmError)return json({error:"No se pudo verificar el registro de notificaciones",code:"PUSH_CHECK_FAILED"},500);
   if(!pushCount&&!fcmCount)return json({error:"Activa las notificaciones de SPEED ARROW en este dispositivo antes de conectarte. Así podrás recibir ofertas en segundo plano.",code:"PUSH_SUBSCRIPTION_REQUIRED"},409);
   const {data:vehicles,error:vehicleError}=await admin.from("vehicles").select("id").eq("rider_id",rider.id).eq("status","active").eq("route_enabled",true).limit(1);
   if(vehicleError)return json({error:vehicleError.message},500);
   if(!vehicles?.length)return json({error:"Necesitas un vehículo aprobado y habilitado para rutas antes de conectarte"},409);
  }else if(rider.availability_status==="busy"){
   return json({error:"Tienes una entrega activa. Finalízala antes de desconectarte."},409);
  }
  const {data:updated,error:updateError}=await admin.from("riders").update({availability_status:body.status,updated_at:new Date().toISOString()}).eq("id",rider.id).select("id,availability_status").single();
  if(updateError)return json({error:updateError.message},500);
  return json({rider:updated},200);
 }
 if(body.action==="advance_status"||body.action==="confirm_pickup_payment"){
  if(!body.orderId||!/^[0-9a-f-]{36}$/i.test(body.orderId)||(body.action==="advance_status"&&![ "accepted","at_pickup","picked_up","in_transit","at_delivery","delivered" ].includes(body.nextStatus)))return json({error:"Solicitud de avance no válida"},400);
  const rpc=body.action==="confirm_pickup_payment"?"rider_confirm_pickup_payment":"rider_advance_delivery_status";
  const args=body.action==="confirm_pickup_payment"
   ?{p_order_id:body.orderId}
   :{p_order_id:body.orderId,p_next_status:body.nextStatus,p_collection:body.collection??null};
  const {data,error}=await userClient.rpc(rpc,args);
  if(error)return json({error:error.message,code:error.code},statusFor(error.code));
  return json(data,200);
 }
 if(body.action==="inbox"){
  const {data:rider,error:riderError}=await admin.from("riders").select("id,legal_name,onboarding_status,availability_status").eq("user_id",user.id).maybeSingle();
  if(riderError)return json({error:riderError.message},500);
  if(!rider)return json({error:"Esta cuenta no tiene perfil de repartidor"},403);
  if(rider.onboarding_status!=="approved")return json({error:"Tu solicitud aún no ha sido aprobada",code:"RIDER_NOT_APPROVED",offers:[]},403);
  const {data:offers,error}=await admin.from("delivery_assignment_offers").select("id,order_id,rider_id,vehicle_id,offer_status,offered_at,expires_at,candidate_snapshot").eq("rider_id",rider.id).eq("offer_status","pending").gt("expires_at",new Date().toISOString()).order("offered_at",{ascending:false}).limit(30);
  if(error)return json({error:error.message},500);
  const ids=[...new Set((offers||[]).map(o=>o.order_id))];let orders:Record<string,unknown>={};
  if(ids.length){const {data:rows,error:e}=await admin.from("delivery_orders").select("id,order_code,delivery_mode,service_type,cargo_description,cargo_weight_kg,fragile,merchant_id,pickup_location_id,source_order_snapshot,pickup_address,delivery_address,recipient_name,recipient_phone,status,price_total_cents,price_currency,price_breakdown").in("id",ids);if(e)return json({error:e.message},500);orders=Object.fromEntries((rows||[]).map(o=>[o.id,o]));}
  const {data:activeRows,error:activeError}=await admin.from("delivery_orders").select("id,order_code,delivery_mode,service_type,cargo_description,cargo_weight_kg,fragile,merchant_id,pickup_location_id,source_order_snapshot,pickup_address,delivery_address,recipient_name,recipient_phone,status,assigned_vehicle_id,price_total_cents,price_currency,updated_at").eq("assigned_rider_id",rider.id).in("status",["assigned","accepted","at_pickup","picked_up","in_transit","at_delivery"]).order("updated_at",{ascending:false}).limit(20);
  if(activeError)return json({error:activeError.message},500);
  const activeIds=(activeRows||[]).map(o=>o.id);
  const allOrderRows:any[]=[...Object.values(orders),...(activeRows||[])];
  const pickupIds=[...new Set(allOrderRows.map(o=>o.pickup_location_id).filter(Boolean))];
  let pickupLocations:Record<string,any>={};
  if(pickupIds.length){
   const {data:locations,error:locationError}=await admin.from("merchant_locations").select("id,name,address,latitude,longitude,contact_phone,merchant_id").in("id",pickupIds);
   if(locationError)return json({error:locationError.message},500);
   pickupLocations=Object.fromEntries((locations||[]).map(l=>[l.id,l]));
  }
  const merchantIds=[...new Set(allOrderRows.map(o=>o.merchant_id).filter(Boolean))];
  let merchants:Record<string,any>={};
  if(merchantIds.length){
   const {data:merchantRows,error:merchantError}=await admin.from("merchants").select("id,trade_name,legal_name").in("id",merchantIds);
   if(merchantError)return json({error:merchantError.message},500);
   merchants=Object.fromEntries((merchantRows||[]).map(m=>[m.id,m]));
  }
  const enrichOrder=(o:any)=>{
   const loc=pickupLocations[o.pickup_location_id],merchant=merchants[o.merchant_id],snapshot=o.source_order_snapshot||{};
   return {...o,merchant_name:merchant?.trade_name||merchant?.legal_name||snapshot.merchant_display_name||loc?.name||"Comercio",
    merchant_phone:snapshot.merchant_phone||loc?.contact_phone||"",
    customer_payment:snapshot.customer_payment||{method:"unknown",status:"unknown",amount_due_cents:null,collect_at_delivery:false},
    pickup_payment:snapshot.pickup_payment||{required:null,amount_due_cents:null,status:"not_provided",instructions:"Confirma con operaciones antes de entregar dinero al comercio."}};
  };
  let routeMetrics:Record<string,unknown>={};
  const routeOrderIds=[...new Set([...ids,...activeIds])];
  if(routeOrderIds.length){
   const {data:metrics,error:metricError}=await admin.from("delivery_order_route_metrics").select("order_id,provider,profile,distance_meters,duration_seconds,origin,destination,route_evidence,calculated_at").in("order_id",routeOrderIds);
   if(metricError)return json({error:metricError.message},500);
   routeMetrics=Object.fromEntries((metrics||[]).map(m=>[m.order_id,m]));
  }
  const compensationPreviews:Record<string,any>={};
  if(activeIds.length){
   const previews=await Promise.all(activeIds.map(async orderId=>{
    const {data,error}=await userClient.rpc("my_rider_delivery_compensation_preview",{p_order_id:orderId});
    return [orderId,error?null:data] as const;
   }));
   for(const [orderId,preview] of previews)compensationPreviews[orderId]=preview;
  }
  const {data:historyRows,error:historyError}=await admin.from("delivery_orders").select("id,order_code,status,delivery_mode,service_type,pickup_address,delivery_address,recipient_name,updated_at,price_total_cents,price_currency").eq("assigned_rider_id",rider.id).in("status",["delivered","cancelled"]).order("updated_at",{ascending:false}).limit(100);
  if(historyError)return json({error:historyError.message},500);
  const historyIds=(historyRows||[]).map(o=>o.id);
  let accruals:any[]=[];
  if(historyIds.length){const {data:rows,error:e}=await admin.from("rider_compensation_accruals").select("id,order_id,base_pay_cents,platform_share_cents,market_bonus_cents,total_pay_cents,currency,status,created_at").eq("rider_id",rider.id).in("order_id",historyIds);if(e)return json({error:e.message},500);accruals=rows||[];}
  const accrualIds=accruals.map(a=>a.id);
  let settledAccrualIds=new Set<string>();
  let settlementStatusByAccrual:Record<string,string>={};
  if(accrualIds.length){
   const {data:settlementItems,error:settlementError}=await admin.from("rider_compensation_settlement_items").select("accrual_id,settlement_id").eq("rider_id",rider.id).in("accrual_id",accrualIds);
   if(settlementError)return json({error:settlementError.message},500);
   const items=settlementItems||[];
   const settlementIds=[...new Set(items.map(x=>x.settlement_id).filter(Boolean))];
   let settlementStatuses:Record<string,string>={};
   if(settlementIds.length){
    const {data:settlements,error:settlementsError}=await admin.from("rider_compensation_settlements").select("id,status").eq("rider_id",rider.id).in("id",settlementIds);
    if(settlementsError)return json({error:settlementsError.message},500);
    settlementStatuses=Object.fromEntries((settlements||[]).map(x=>[x.id,x.status]));
   }
   for(const item of items){
    const status=settlementStatuses[item.settlement_id]||"unknown";
    settlementStatusByAccrual[item.accrual_id]=status;
    if(status==="paid")settledAccrualIds.add(item.accrual_id);
   }
  }
  const accrualByOrder=Object.fromEntries(accruals.map(a=>[a.order_id,{...a,settlement_status:settledAccrualIds.has(a.id)?"paid":a.status==="approved"?"approved_unpaid":a.status}]));
  const history=(historyRows||[]).map(o=>({...o,compensation:accrualByOrder[o.id]||null}));
  const sum=(rows:any[])=>rows.reduce((n,a)=>n+Number(a.total_pay_cents||0),0);
  const nonVoidAccruals=accruals.filter(a=>a.status!=="void");
  const approvedAccruals=accruals.filter(a=>a.status==="approved");
  const approvedUnpaidAccruals=approvedAccruals.filter(a=>!settledAccrualIds.has(a.id));
  const paidAccruals=approvedAccruals.filter(a=>settledAccrualIds.has(a.id));
  const finance={history,completed:history.filter(o=>o.status==="delivered"),total_cents:sum(nonVoidAccruals),pending_review_cents:sum(accruals.filter(a=>a.status==="pending_review")),approved_unpaid_cents:sum(approvedUnpaidAccruals),approved_cents:sum(approvedAccruals),paid_cents:sum(paidAccruals),currency:"MXN"};
  return json({rider:{id:rider.id,name:rider.legal_name,availability_status:rider.availability_status},offers:(offers||[]).filter(o=>orders[o.order_id]).map(o=>({offer_id:o.id,order_id:o.order_id,rider_id:o.rider_id,vehicle_id:o.vehicle_id,status:o.offer_status,offered_at:o.offered_at,expires_at:o.expires_at,candidate_snapshot:o.candidate_snapshot,order:{...enrichOrder(orders[o.order_id]),route_metric:routeMetrics[o.order_id]||null,expected_compensation:o.candidate_snapshot?.expected_compensation||orders[o.order_id]?.source_order_snapshot?.expected_compensation||null}})),active_orders:(activeRows||[]).map(o=>{const loc=pickupLocations[o.pickup_location_id];return {...enrichOrder(o),pickup_name:enrichOrder(o).merchant_name,pickup_address:{...(o.pickup_address||{}),formatted:o.pickup_address?.formatted||loc?.address?.formatted||null,latitude:loc?.latitude??o.pickup_address?.latitude??null,longitude:loc?.longitude??o.pickup_address?.longitude??null},route_metric:routeMetrics[o.id]||null,expected_compensation:compensationPreviews[o.id]||null};}),finance},200);
 }
 if(body.action==="accept"||body.action==="reject"){
  if(!body.offerId||!/^[0-9a-f-]{36}$/i.test(body.offerId))return json({error:"offerId inválido"},400);
  const rpc=body.action==="accept"?"accept_delivery_offer":"reject_delivery_offer";
  const args=body.action==="accept"?{p_offer_id:body.offerId}:{p_offer_id:body.offerId,p_reason:String(body.reason||"Rechazada por el repartidor").slice(0,500)};
  const {data,error}=await userClient.rpc(rpc,args);
  if(error)return json({error:error.message,code:error.code},statusFor(error.code));
  if(body.action==="accept"&&data?.order_id){
   // The RPC has committed the assignment. Route calculation is best-effort:
   // a Mapbox outage must never roll back or hide a successful acceptance.
   try{
    const routeResponse=await fetch(url+"/functions/v1/route-metrics",{
     method:"POST",
     headers:{"Authorization":auth,"apikey":anon,"Content-Type":"application/json"},
     body:JSON.stringify({order_id:data.order_id})
    });
    const routeBody=await routeResponse.json().catch(()=>null);
    return json({...data,route_metrics:routeResponse.ok?routeBody:{status:"pending",error:routeBody?.error||"route_calculation_unavailable"}},200);
   }catch{
    return json({...data,route_metrics:{status:"pending",error:"route_calculation_unavailable"}},200);
   }
  }
  return json(data,200);
 }
 if(body.action==="create"){
  if(!body.orderId||!/^[0-9a-f-]{36}$/i.test(body.orderId))return json({error:"orderId inválido"},400);
  const {data,error}=await userClient.rpc("start_delivery_dispatch",{p_order_id:body.orderId,p_ttl_seconds:Math.max(15,Math.min(180,Number(body.ttlSeconds)||45))});
  if(error)return json({error:error.message,code:error.code},statusFor(error.code));return json(data,200);
 }
 if(body.action==="admin_overview"){
  const {data:membership,error:me}=await admin.from("organization_memberships").select("role,status").eq("user_id",user.id).eq("status","active").in("role",["platform_owner","platform_admin","dispatcher"]).limit(1).maybeSingle();
  if(me)return json({error:me.message},500);
  if(!membership)return json({error:"No autorizado para consultar las ofertas operativas"},403);
  const {data:offers,error:offerError}=await admin.from("delivery_assignment_offers").select("id,order_id,rider_id,vehicle_id,offer_status,offered_at,expires_at,responded_at").order("offered_at",{ascending:false}).limit(100);
  if(offerError)return json({error:offerError.message},500);
  const ids=[...new Set((offers||[]).map(o=>o.order_id))];
  let orders:Record<string,unknown>={};
  if(ids.length){
   const {data:rows,error:orderError}=await admin.from("delivery_orders").select("id,order_code,status,assigned_rider_id,requested_at").in("id",ids);
   if(orderError)return json({error:orderError.message},500);
   orders=Object.fromEntries((rows||[]).map(o=>[o.id,o]));
  }
  return json({offers:(offers||[]).map(o=>({...o,order:orders[o.order_id]||null})).filter(o=>o.order),fetchedAt:new Date().toISOString()},200);
 }
 if(body.action==="monitor"){
  if(!body.orderId||!/^[0-9a-f-]{36}$/i.test(body.orderId))return json({error:"orderId inválido"},400);
  const {data:membership,error:me}=await admin.from("organization_memberships").select("role,status").eq("user_id",user.id).eq("status","active").in("role",["platform_owner","platform_admin","dispatcher"]).limit(1).maybeSingle();
  if(me)return json({error:me.message},500);if(!membership)return json({error:"No autorizado para consultar el despacho"},403);
  const [{data:order,error:oe},{data:offers,error:fe}]=await Promise.all([
   admin.from("delivery_orders").select("id,order_code,status,assigned_rider_id,assigned_vehicle_id,updated_at").eq("id",body.orderId).maybeSingle(),
   admin.from("delivery_assignment_offers").select("id,rider_id,vehicle_id,offer_status,offered_at,expires_at,responded_at,response_reason").eq("order_id",body.orderId).order("offered_at",{ascending:false}).limit(50)
  ]);
  if(oe||fe)return json({error:oe?.message||fe?.message},500);if(!order)return json({error:"Pedido no encontrado"},404);
  const {data:routeMetric}=await admin.from("delivery_order_route_metrics").select("id,provider,profile,distance_meters,duration_seconds,origin,destination,route_evidence,calculated_at").eq("order_id",body.orderId).maybeSingle();
  return json({order,route_metric:routeMetric||null,offers:(offers||[]).map(o=>({offer_id:o.id,rider_id:o.rider_id,vehicle_id:o.vehicle_id,status:o.offer_status,offered_at:o.offered_at,expires_at:o.expires_at,responded_at:o.responded_at,response_reason:o.response_reason})),fetchedAt:new Date().toISOString()},200);
 }
 return json({error:"Acción no reconocida"},400);
});
function statusFor(code?:string){if(code==="42501")return 403;if(code==="P0002")return 404;if(code==="23505"||code==="23514")return 409;return 400}
function json(value:unknown,status:number){return new Response(JSON.stringify(value),{status,headers:{...cors,"Content-Type":"application/json"}})}
