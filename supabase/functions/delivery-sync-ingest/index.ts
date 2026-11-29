import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'

const ALLOWED = new Set([
  'order.assigned',
  'rider.assignment.accepted',
  'rider.assignment.rejected',
  'order.status.changed',
])
const MAX_EVENTS = 100
const MAX_BODY_BYTES = 256_000

type IncomingEvent = {
  eventId: string
  type: string
  aggregateId: string
  occurredAt: string
  payload: Record<string, unknown>
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

function validateEvent(value: unknown): value is IncomingEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const e = value as Record<string, unknown>
  return typeof e.eventId === 'string' && e.eventId.length >= 8 && e.eventId.length <= 180
    && typeof e.type === 'string' && ALLOWED.has(e.type)
    && typeof e.aggregateId === 'string' && e.aggregateId.length > 0 && e.aggregateId.length <= 120
    && typeof e.occurredAt === 'string' && Number.isFinite(Date.parse(e.occurredAt))
    && !!e.payload && typeof e.payload === 'object' && !Array.isArray(e.payload)
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405)
  const contentLength = Number(req.headers.get('content-length') || 0)
  if (contentLength > MAX_BODY_BYTES) return json({ error: 'PAYLOAD_TOO_LARGE' }, 413)
  const authorization = req.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) return json({ error: 'UNAUTHORIZED' }, 401)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ error: 'SERVER_NOT_CONFIGURED' }, 500)

  // Caller-scoped client verifies the JWT and reads only the caller's own membership.
  const caller = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data: userData, error: userError } = await caller.auth.getUser()
  if (userError || !userData.user) return json({ error: 'UNAUTHORIZED' }, 401)
  const userId = userData.user.id

  const { data: membership, error: membershipError } = await caller
    .from('delivery_memberships')
    .select('role,rider_id,active')
    .eq('user_id', userId)
    .maybeSingle()
  if (membershipError) return json({ error: 'MEMBERSHIP_LOOKUP_FAILED' }, 500)
  if (!membership || !membership.active) return json({ error: 'MEMBERSHIP_INACTIVE' }, 403)

  let body: { schema?: string; events?: unknown[] }
  try {
    const raw = await req.text()
    if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) return json({ error: 'PAYLOAD_TOO_LARGE' }, 413)
    body = JSON.parse(raw)
  } catch {
    return json({ error: 'INVALID_JSON' }, 400)
  }
  if (body?.schema !== 'jazbelx.delivery.sync-batch.v1' || !Array.isArray(body.events)
      || body.events.length < 1 || body.events.length > MAX_EVENTS) {
    return json({ error: 'INVALID_BATCH' }, 400)
  }
  if (!body.events.every(validateEvent)) return json({ error: 'INVALID_EVENT' }, 400)

  const rejected: Array<{ eventId: string; code: string }> = []
  const eligible: IncomingEvent[] = []
  for (const event of body.events as IncomingEvent[]) {
    const riderEvent = event.type.startsWith('rider.assignment.')
    if (riderEvent) {
      if (membership.role !== 'rider' || event.payload.riderId !== membership.rider_id) {
        rejected.push({ eventId: event.eventId, code: 'ROLE_OR_RIDER_MISMATCH' })
        continue
      }
    } else if (membership.role !== 'operator' && membership.role !== 'admin') {
      rejected.push({ eventId: event.eventId, code: 'ROLE_FORBIDDEN' })
      continue
    }
    eligible.push(event)
  }

  if (!eligible.length) return json({ accepted: [], rejected })

  // Privileged key stays server-side. The actor is always derived from the verified JWT,
  // never copied from client-supplied actorType / actorId fields.
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const rows = eligible.map((event) => ({
    event_id: event.eventId,
    event_type: event.type,
    aggregate_id: event.aggregateId,
    actor_user_id: userId,
    actor_role: membership.role,
    actor_rider_id: membership.role === 'rider' ? membership.rider_id : null,
    occurred_at: event.occurredAt,
    payload: event.payload,
  }))
  const { data, error } = await admin
    .from('delivery_sync_events')
    .upsert(rows, { onConflict: 'event_id', ignoreDuplicates: true })
    .select('event_id')
  if (error) return json({ accepted: [], rejected: [...rejected, ...eligible.map(e => ({ eventId: e.eventId, code: 'PERSISTENCE_FAILED' }))] }, 500)

  const inserted = new Set((data || []).map(row => row.event_id))
  const alreadySeen = eligible.filter(event => !inserted.has(event.eventId)).map(event => event.eventId)
  return json({
    accepted: [...inserted],
    duplicates: alreadySeen,
    rejected,
    receivedBy: userId,
    note: 'Evento recibido e idempotente. Este endpoint aún no modifica el estado autoritativo del pedido ni ejecuta asignaciones.',
  })
})
