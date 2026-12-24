import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})
const uuid = (v: unknown): v is string => typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (!['GET','POST'].includes(req.method)) return json({ error:'METHOD_NOT_ALLOWED' },405)
  const url = Deno.env.get('SUPABASE_URL')!
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const authHeader = req.headers.get('Authorization') || ''
  if (!authHeader.startsWith('Bearer ')) return json({ error:'AUTH_REQUIRED' },401)
  const userClient = createClient(url, anon, { global:{ headers:{ Authorization:authHeader } }, auth:{ persistSession:false } })
  const { data:authData, error:authError } = await userClient.auth.getUser()
  if (authError || !authData.user) return json({ error:'INVALID_SESSION' },401)
  const server = createClient(url, serviceKey, { auth:{ persistSession:false } })

  if (req.method === 'POST') {
    let body: Record<string,unknown>
    try { body = await req.json() } catch { return json({ error:'INVALID_JSON' },400) }
    const lat=Number(body.latitude), lng=Number(body.longitude), accuracy=Number(body.accuracyMeters)
    const heading=body.headingDegrees == null ? null : Number(body.headingDegrees)
    const speed=body.speedMetersPerSecond == null ? null : Number(body.speedMetersPerSecond)
    if (!Number.isFinite(lat)||lat < -90||lat > 90||!Number.isFinite(lng)||lng < -180||lng > 180||
        !Number.isFinite(accuracy)||accuracy < 0||accuracy > 1000||
        (heading!==null&&(!Number.isFinite(heading)||heading<0||heading>360))||
        (speed!==null&&(!Number.isFinite(speed)||speed<0))) return json({ error:'INVALID_LOCATION' },400)
    const { data:rider, error:riderError } = await server.from('riders')
      .select('id,organization_id,onboarding_status,availability_status')
      .eq('user_id',authData.user.id).maybeSingle()
    if (riderError || !rider) return json({ error:'RIDER_PROFILE_NOT_FOUND' },403)
    if (rider.onboarding_status!=='approved' || rider.availability_status!=='available')
      return json({ error:'RIDER_NOT_ONLINE' },409)
    const now = new Date().toISOString()
    const { error:writeError } = await server.from('rider_live_locations').upsert({
      rider_id:rider.id, organization_id:rider.organization_id, latitude:lat, longitude:lng,
      accuracy_meters:accuracy, heading_degrees:heading, speed_meters_per_second:speed,
      captured_at:now, updated_at:now,
    },{ onConflict:'rider_id' })
    if (writeError) return json({ error:'LOCATION_SAVE_FAILED', message:writeError.message },500)
    return json({ success:true, capturedAt:now })
  }

  // The staff RPC enforces platform_owner/platform_admin and organization scope.
  const { data:review, error:staffError } = await userClient.rpc('admin_list_rider_applications',{ p_status:'approved' })
  if (staffError || !review?.success) return json({ error:'ADMIN_PERMISSION_REQUIRED' },403)
  const approved = (review.applications || []).filter((r: {rider_id:string})=>uuid(r.rider_id))
  const approvedIds = approved.map((r: {rider_id:string})=>r.rider_id)
  const names = new Map(approved.map((r: {rider_id:string,legal_name?:string})=>[r.rider_id,r.legal_name || 'Repartidor']))
  if (!approvedIds.length) return json({ locations:[], fetchedAt:new Date().toISOString(), freshnessSeconds:120 })
  // Return the latest stored point for every approved rider, even when stale.
  // The admin map must distinguish stale GPS from missing riders, not silently hide them.
  const { data:rows, error:readError } = await server.from('rider_live_locations')
    .select('rider_id,latitude,longitude,accuracy_meters,heading_degrees,speed_meters_per_second,captured_at,updated_at')
    .in('rider_id',approvedIds)
    .order('updated_at',{ascending:false}).limit(300)
  if (readError) return json({ error:'LOCATION_READ_FAILED' },500)
  const locations = (rows || []).map((row: Record<string,any>) => {
    const timestamp = Date.parse(row.captured_at || row.updated_at || '')
    const ageSeconds = Number.isFinite(timestamp) ? Math.max(0,Math.floor((Date.now()-timestamp)/1000)) : null
    return { ...row, rider_name:names.get(row.rider_id) || 'Repartidor',
      is_recent:ageSeconds !== null && ageSeconds <= 120, age_seconds:ageSeconds }
  })
  return json({ locations, fetchedAt:new Date().toISOString(), freshnessSeconds:120 })
})
