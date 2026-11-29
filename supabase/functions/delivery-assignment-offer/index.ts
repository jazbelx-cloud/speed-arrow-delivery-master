import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)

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
  const action = body.action
  const offerId = body.offerId

  const server = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  if (action === 'monitor') {
    if (!['operator','admin'].includes(membership.role)) return json({ error: 'ROLE_FORBIDDEN' }, 403)
    const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : ''
    if (!orderId || orderId.length > 120) return json({ error: 'INVALID_ORDER_ID' }, 400)
    const { data: order, error: orderError } = await server.from('delivery_orders')
      .select('order_id,status,assigned_rider_id,updated_at').eq('order_id', orderId).maybeSingle()
    if (orderError) return json({ error: 'ORDER_LOOKUP_FAILED', detail: orderError.message }, 500)
    if (!order) return json({ error: 'ORDER_NOT_FOUND' }, 404)
    const [{ data: offers, error: offersError }, { data: candidates, error: candidatesError }] = await Promise.all([
      server.from('delivery_assignment_offers').select('offer_id,order_id,rider_id,status,created_at,expires_at,responded_at,response_reason').eq('order_id', orderId).order('created_at', { ascending: false }).limit(30),
      server.from('delivery_assignment_candidate_queue').select('rider_id,position,status,route_verified,vehicle_verified,evidence,updated_at').eq('order_id', orderId).order('position', { ascending: true }).limit(20),
    ])
    if (offersError) return json({ error: 'OFFERS_LOOKUP_FAILED', detail: offersError.message }, 500)
    if (candidatesError) return json({ error: 'CANDIDATE_QUEUE_LOOKUP_FAILED', detail: candidatesError.message }, 500)
    return json({ order, offers: offers || [], candidates: candidates || [], fetchedAt: new Date().toISOString() })
  }

  if (action === 'inbox') {
    if (membership.role !== 'rider' || !membership.rider_id) return json({ error: 'ROLE_FORBIDDEN' }, 403)
    const { data: offers, error: offersError } = await server.from('delivery_assignment_offers')
      .select('offer_id,order_id,rider_id,status,created_at,expires_at')
      .eq('rider_id', membership.rider_id).eq('status', 'pending')
      .order('created_at', { ascending: false }).limit(30)
    if (offersError) return json({ error: 'INBOX_LOOKUP_FAILED', detail: offersError.message }, 500)
    const orderIds = [...new Set((offers || []).map((offer) => offer.order_id))]
    let orders: Array<{order_id:string,status:string,assigned_rider_id:string|null,updated_at:string}> = []
    if (orderIds.length) {
      const { data, error } = await server.from('delivery_orders')
        .select('order_id,status,assigned_rider_id,updated_at').in('order_id', orderIds)
      if (error) return json({ error: 'ORDER_LOOKUP_FAILED', detail: error.message }, 500)
      orders = data || []
    }
    const byId = new Map(orders.map((order) => [order.order_id, order]))
    const now = Date.now()
    const items = (offers || []).filter((offer) => {
      const order = byId.get(offer.order_id)
      return Date.parse(offer.expires_at) > now && order?.status === 'assigned' && order.assigned_rider_id === membership.rider_id
    }).map((offer) => ({ ...offer, order: byId.get(offer.order_id) }))
    return json({ riderId: membership.rider_id, offers: items, fetchedAt: new Date().toISOString() })
  }
  if (!uuid(offerId)) return json({ error: 'INVALID_OFFER_ID' }, 400)
  if (action === 'create') {
    if (!['operator','admin'].includes(membership.role)) return json({ error: 'ROLE_FORBIDDEN' }, 403)
    const orderId = typeof body.orderId === 'string' ? body.orderId.trim() : ''
    const riderId = typeof body.riderId === 'string' ? body.riderId.trim() : ''
    const ttlSeconds = Number.isInteger(body.ttlSeconds) ? Number(body.ttlSeconds) : 45
    if (!orderId || orderId.length > 120 || !riderId || riderId.length > 120 ||
        ttlSeconds < 10 || ttlSeconds > 300) return json({ error: 'INVALID_OFFER' }, 400)
    const { data, error } = await server.rpc('delivery_create_assignment_offer', {
      p_offer_id: offerId, p_order_id: orderId, p_rider_id: riderId,
      p_actor_user_id: authData.user.id, p_ttl_seconds: ttlSeconds,
    })
    if (error) return json({ error: error.message || 'OFFER_CREATE_FAILED', code: error.code }, 409)
    const { data: riderMember } = await server.from('delivery_memberships')
      .select('user_id').eq('rider_id',riderId).eq('role','rider').eq('active',true).maybeSingle()
    // Keep the reviewed candidate queue aligned with the first live offer.
    // If this order has a prepared queue, mark exactly this rider as offered.
    await server.from('delivery_assignment_candidate_queue')
      .update({ status:'offered', updated_at:new Date().toISOString() })
      .eq('order_id',orderId).eq('rider_id',riderId).eq('status','queued')
    if (riderMember?.user_id) {
      await server.from('delivery_notifications').upsert({
        notification_key:`offer-created:${offerId}:${riderMember.user_id}`,
        user_id:riderMember.user_id, category:'dispatch_attention',
        title:'Nueva oferta de entrega',
        body:`Tienes una nueva oferta para el pedido ${orderId}. Responde antes de que venza.`,
        data:{ offerId, orderId, expiresAt:data?.expiresAt, action:'open_rider_inbox' },
        status:'pending',
      },{ onConflict:'notification_key', ignoreDuplicates:true })
    }
    return json(data)
  }

  if (action === 'accept' || action === 'reject') {
    if (membership.role !== 'rider' || !membership.rider_id) return json({ error: 'ROLE_FORBIDDEN' }, 403)
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 500) : ''
    const { data, error } = await server.rpc('delivery_respond_assignment_offer', {
      p_offer_id: offerId, p_actor_user_id: authData.user.id,
      p_response: action, p_reason: reason,
    })
    if (error) return json({ error: error.message || 'OFFER_RESPONSE_FAILED', code: error.code }, 409)
    if (data?.orderId) {
      await server.from('delivery_assignment_candidate_queue')
        .update({ status: action === 'accept' ? 'accepted' : 'rejected', updated_at:new Date().toISOString() })
        .eq('order_id',data.orderId).eq('rider_id',membership.rider_id).eq('status','offered')
      if (action === 'accept') {
        await server.from('delivery_assignment_candidate_queue')
          .update({ status:'skipped', updated_at:new Date().toISOString() })
          .eq('order_id',data.orderId).eq('status','queued')
      } else {
        // Rejection immediately advances to the next operator-reviewed candidate.
        await server.rpc('delivery_advance_expired_offer', { p_offer_id:offerId })
      }
    }
    const { data: operators } = await server.from('delivery_memberships')
      .select('user_id').eq('active',true).in('role',['operator','admin'])
    if (operators?.length && data?.orderId) {
      const accepted = action === 'accept'
      const rows = operators.map((op) => ({
        notification_key:`offer-${action}:${offerId}:${op.user_id}`,
        user_id:op.user_id, category:accepted ? 'offer_accepted' : 'offer_rejected',
        title:accepted ? 'Oferta aceptada' : 'Oferta rechazada',
        body:`El repartidor ${membership.rider_id} ${accepted ? 'aceptó' : 'rechazó'} el pedido ${data.orderId}.`,
        data:{ offerId, orderId:data.orderId, riderId:membership.rider_id },
        status:'pending',
      }))
      await server.from('delivery_notifications').upsert(rows,{ onConflict:'notification_key', ignoreDuplicates:true })
    }
    return json(data)
  }

  if (action === 'expire') {
    if (!['operator','admin'].includes(membership.role)) return json({ error: 'ROLE_FORBIDDEN' }, 403)
    const { data, error } = await server.rpc('delivery_expire_assignment_offer', {
      p_offer_id: offerId, p_actor_user_id: authData.user.id,
    })
    if (error) return json({ error: error.message || 'OFFER_EXPIRY_FAILED', code: error.code }, 409)
    return json(data)
  }
  return json({ error: 'UNSUPPORTED_ACTION' }, 400)
})
