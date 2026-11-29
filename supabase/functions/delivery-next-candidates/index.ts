import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405)
  const authorization = req.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) return json({ error: 'UNAUTHORIZED' }, 401)
  const url = Deno.env.get('SUPABASE_URL')
  const anon = Deno.env.get('SUPABASE_ANON_KEY')
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !anon || !service) return json({ error: 'SERVER_NOT_CONFIGURED' }, 500)

  const caller = createClient(url, anon, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: authData, error: authError } = await caller.auth.getUser()
  if (authError || !authData.user) return json({ error: 'UNAUTHORIZED' }, 401)
  const { data: membership, error: membershipError } = await caller
    .from('delivery_memberships').select('role,active')
    .eq('user_id', authData.user.id).maybeSingle()
  if (membershipError) return json({ error: 'MEMBERSHIP_LOOKUP_FAILED' }, 500)
  if (!membership?.active || !['operator','admin'].includes(membership.role)) {
    return json({ error: 'DISPATCH_PERMISSION_REQUIRED' }, 403)
  }

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return json({ error: 'INVALID_JSON' }, 400) }
  const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : ''
  const excludedRiderId = typeof body.excludedRiderId === 'string' ? body.excludedRiderId.trim() : ''
  if (!orderId || orderId.length > 120 || excludedRiderId.length > 120) {
    return json({ error: 'INVALID_REQUEST' }, 400)
  }

  const server = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: order, error: orderError } = await server
    .from('delivery_orders').select('order_id,status,assigned_rider_id')
    .eq('order_id', orderId).maybeSingle()
  if (orderError) return json({ error: 'ORDER_LOOKUP_FAILED' }, 500)
  if (!order) return json({ error: 'ORDER_NOT_FOUND' }, 404)
  if (order.status !== 'ready' || order.assigned_rider_id) {
    return json({ error: 'ORDER_NOT_IN_READY_QUEUE' }, 409)
  }

  const { data: riders, error: ridersError } = await server
    .from('delivery_rider_presence')
    .select('rider_id,availability,active')
    .eq('active', true)
    .in('availability', ['available','busy'])
    .order('rider_id', { ascending: true })
    .limit(200)
  if (ridersError) return json({ error: 'RIDER_LOOKUP_FAILED' }, 500)

  const eligibleIds = (riders ?? [])
    .filter((r) => r.rider_id !== excludedRiderId)
    .map((r) => r.rider_id)
  if (eligibleIds.length === 0) return json({
    orderId, candidates: [], requiresOperatorApproval: true,
    warning: 'NO_ELIGIBLE_RIDER_FOUND',
    excludedChecks: ['vehicle_capacity','route_compatibility','gps_freshness','eta','delivery_windows'],
  })

  const { data: memberships, error: memberError } = await server
    .from('delivery_memberships').select('rider_id,active,role')
    .in('rider_id', eligibleIds).eq('active', true).eq('role', 'rider')
  if (memberError) return json({ error: 'RIDER_IDENTITY_LOOKUP_FAILED' }, 500)
  const activeRiderIds = new Set((memberships ?? []).map((m) => m.rider_id))
  const validRiders = (riders ?? []).filter((r) => activeRiderIds.has(r.rider_id) && r.rider_id !== excludedRiderId)
  if (validRiders.length === 0) return json({
    orderId, candidates: [], requiresOperatorApproval: true,
    warning: 'NO_ACTIVE_RIDER_IDENTITIES',
    excludedChecks: ['vehicle_capacity','route_compatibility','gps_freshness','eta','delivery_windows'],
  })

  const { data: assignments, error: assignmentError } = await server
    .from('delivery_order_assignments').select('rider_id')
    .in('rider_id', validRiders.map((r) => r.rider_id))
    .in('status', ['active','accepted'])
  if (assignmentError) return json({ error: 'ACTIVE_LOAD_LOOKUP_FAILED' }, 500)
  const counts = new Map<string, number>()
  for (const a of assignments ?? []) counts.set(a.rider_id, (counts.get(a.rider_id) ?? 0) + 1)

  const candidates = validRiders
    .map((r) => ({ riderId: r.rider_id, availability: r.availability, activeOrders: counts.get(r.rider_id) ?? 0 }))
    .filter((r) => r.activeOrders < 2)
    .sort((a, b) => a.activeOrders - b.activeOrders || a.riderId.localeCompare(b.riderId))
    .map((r, index) => ({ ...r, workloadRank: index + 1, status: 'preliminary_candidate' }))

  return json({
    orderId, candidates, requiresOperatorApproval: true,
    warning: candidates.length ? 'PRELIMINARY_ONLY_VERIFY_VEHICLE_AND_ROUTE' : 'NO_CANDIDATE_UNDER_ACTIVE_ORDER_LIMIT',
    excludedChecks: ['vehicle_capacity','route_compatibility','gps_freshness','eta','delivery_windows'],
    limit: 2,
  })
})
