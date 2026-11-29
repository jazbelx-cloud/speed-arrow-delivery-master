import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error:'METHOD_NOT_ALLOWED' },405)
  const authorization = req.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) return json({ error:'UNAUTHORIZED' },401)
  const url = Deno.env.get('SUPABASE_URL')
  const anon = Deno.env.get('SUPABASE_ANON_KEY')
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !anon || !service) return json({ error:'SERVER_NOT_CONFIGURED' },500)
  const caller = createClient(url,anon,{global:{headers:{Authorization:authorization}},auth:{persistSession:false,autoRefreshToken:false}})
  const {data:authData,error:authError}=await caller.auth.getUser()
  if(authError || !authData.user) return json({error:'UNAUTHORIZED'},401)
  const {data:membership,error:memberError}=await caller.from('delivery_memberships')
    .select('role,active').eq('user_id',authData.user.id).maybeSingle()
  if(memberError) return json({error:'MEMBERSHIP_LOOKUP_FAILED'},500)
  if(!membership?.active || !['operator','admin'].includes(membership.role)) return json({error:'DISPATCH_PERMISSION_REQUIRED'},403)

  let body: Record<string,unknown>
  try { body=await req.json() } catch { return json({error:'INVALID_JSON'},400) }
  const orderId=typeof body.orderId==='string'?body.orderId.trim():''
  const candidates=Array.isArray(body.candidates)?body.candidates:[]
  if(!orderId || orderId.length>120 || candidates.length<1 || candidates.length>20) return json({error:'INVALID_QUEUE'},400)
  const seen=new Set<string>()
  const rows=[]
  for(let i=0;i<candidates.length;i++){
    const candidate=candidates[i] as Record<string,unknown>
    const riderId=typeof candidate.riderId==='string'?candidate.riderId.trim():''
    const evidence=(candidate.evidence && typeof candidate.evidence==='object' && !Array.isArray(candidate.evidence))
      ? candidate.evidence as Record<string,unknown> : {}
    const distanceMeters=Number(evidence.distanceMeters)
    const durationSeconds=Number(evidence.durationSeconds)
    const capacityUnits=Number(evidence.vehicleCapacityUnits)
    const loadUnits=Number(evidence.orderLoadUnits)
    const vehicleId=typeof evidence.vehicleId==='string'?evidence.vehicleId.trim():''
    const routeProvider=typeof evidence.routeProvider==='string'?evidence.routeProvider.trim():''
    if(!riderId || riderId.length>120 || seen.has(riderId)) return json({error:'INVALID_OR_DUPLICATE_RIDER',index:i},400)
    seen.add(riderId)
    if(candidate.routeVerified!==true || candidate.vehicleVerified!==true ||
      !Number.isFinite(distanceMeters) || distanceMeters<=0 ||
      !Number.isFinite(durationSeconds) || durationSeconds<=0 ||
      !Number.isFinite(capacityUnits) || capacityUnits<=0 ||
      !Number.isFinite(loadUnits) || loadUnits<=0 || loadUnits>capacityUnits ||
      !vehicleId || !routeProvider) return json({error:'VERIFICATION_EVIDENCE_REQUIRED',index:i},400)
    rows.push({
      order_id:orderId,rider_id:riderId,position:i+1,created_by:authData.user.id,
      route_verified:true,vehicle_verified:true,
      evidence:{routeProvider,distanceMeters,durationSeconds,vehicleId,vehicleCapacityUnits:capacityUnits,orderLoadUnits:loadUnits,
        operatorAttestedAt:new Date().toISOString()},
      status:'queued',
    })
  }
  const server=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}})
  const {data:order,error:orderError}=await server.from('delivery_orders')
    .select('order_id,status,assigned_rider_id').eq('order_id',orderId).maybeSingle()
  if(orderError) return json({error:'ORDER_LOOKUP_FAILED'},500)
  if(!order || order.status!=='ready' || order.assigned_rider_id) return json({error:'ORDER_NOT_IN_READY_QUEUE'},409)
  const {error:insertError}=await server.from('delivery_assignment_candidate_queue').insert(rows)
  if(insertError) return json({error:'CANDIDATE_QUEUE_SAVE_FAILED',detail:insertError.code},409)
  return json({ok:true,orderId,queued:rows.length,requiresInitialOffer:true,
    note:'Send the first offer using delivery-assignment-offer. Subsequent verified candidates advance after expiry.'})
})
