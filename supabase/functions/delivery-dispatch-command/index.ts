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
    .from('delivery_memberships').select('role,rider_id,active')
    .eq('user_id', authData.user.id).maybeSingle()
  if (membershipError) return json({ error: 'MEMBERSHIP_LOOKUP_FAILED' }, 500)
  if (!membership?.active) return json({ error: 'MEMBERSHIP_INACTIVE' }, 403)

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return json({ error: 'INVALID_JSON' }, 400) }
  const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : ''
  const commandId = typeof body.commandId === 'string' ? body.commandId : ''
  const action = body.action
  if (!orderId || orderId.length > 120 || !/^[0-9a-f-]{36}$/i.test(commandId)) {
    return json({ error: 'INVALID_COMMAND' }, 400)
  }

  const server = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  if (action === 'assign') {
    if (!['operator','admin'].includes(membership.role)) return json({ error: 'ROLE_FORBIDDEN' }, 403)
    const riderId = typeof body.riderId === 'string' ? body.riderId.trim() : ''
    if (!riderId || riderId.length > 120) return json({ error: 'INVALID_RIDER' }, 400)
    const { data, error } = await server.rpc('delivery_assign_order', {
      p_order_id: orderId, p_rider_id: riderId, p_command_id: commandId,
      p_actor_user_id: authData.user.id,
    })
    if (error) return json({ error: error.message || 'ASSIGNMENT_FAILED', code: error.code }, 409)
    return json(data)
  }

  if (action === 'reject') {
    if (membership.role !== 'rider' || !membership.rider_id) return json({ error: 'ROLE_FORBIDDEN' }, 403)
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : ''
    const { data, error } = await server.rpc('delivery_reject_assignment', {
      p_order_id: orderId, p_command_id: commandId, p_reason: reason,
      p_actor_user_id: authData.user.id,
    })
    if (error) return json({ error: error.message || 'REJECTION_FAILED', code: error.code }, 409)
    return json(data)
  }
  return json({ error: 'UNSUPPORTED_ACTION' }, 400)
})
