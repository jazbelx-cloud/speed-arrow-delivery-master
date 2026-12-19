import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'

const corsHeaders = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { status: 200, headers: corsHeaders })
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
  const server = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  // Permit approved riders and active administrative operators to register
  // a push endpoint. The same worker delivers both categories of alerts.
  const { data: adminMembership, error: adminError } = await server.from('organization_memberships')
    .select('id').eq('user_id', authData.user.id).in('role', ['platform_owner','platform_admin','dispatcher'])
    .eq('status', 'active').limit(1).maybeSingle()
  if (adminError) return json({ error: 'ADMIN_MEMBERSHIP_LOOKUP_FAILED' }, 500)
  if (!adminMembership) {
    const { data: rider, error: riderError } = await server.from('riders')
      .select('id,organization_id,onboarding_status').eq('user_id', authData.user.id).maybeSingle()
    if (riderError) return json({ error: 'RIDER_LOOKUP_FAILED' }, 500)
    if (!rider || rider.onboarding_status !== 'approved') return json({ error: 'RIDER_NOT_APPROVED' }, 403)
    const { data: membership, error: membershipError } = await server.from('organization_memberships')
      .select('id').eq('organization_id', rider.organization_id)
      .eq('user_id', authData.user.id).eq('role', 'rider').eq('status', 'active').maybeSingle()
    if (membershipError) return json({ error: 'MEMBERSHIP_LOOKUP_FAILED' }, 500)
    if (!membership) return json({ error: 'MEMBERSHIP_INACTIVE' }, 403)
  }

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return json({ error: 'INVALID_JSON' }, 400) }
  const action = body.action

  if (action === 'save') {
    const sub = body.subscription as Record<string, unknown> | undefined
    const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : ''
    const keys = sub?.keys as Record<string, unknown> | undefined
    const p256dh = typeof keys?.p256dh === 'string' ? keys.p256dh : ''
    const auth = typeof keys?.auth === 'string' ? keys.auth : ''
    if (!endpoint.startsWith('https://') || endpoint.length > 3000 || !p256dh || !auth) {
      return json({ error: 'INVALID_PUSH_SUBSCRIPTION' }, 400)
    }
    const { error } = await server.from('delivery_push_subscriptions').upsert({
      user_id: authData.user.id, endpoint, p256dh, auth_secret: auth,
      user_agent: typeof body.userAgent === 'string' ? body.userAgent.slice(0,300) : null,
      active: true, updated_at: new Date().toISOString(),
    }, { onConflict: 'endpoint' })
    if (error) return json({ error: 'SUBSCRIPTION_SAVE_FAILED' }, 500)
    return json({ ok: true, status: 'registered' })
  }

  if (action === 'remove') {
    const endpoint = typeof body.endpoint === 'string' ? body.endpoint : ''
    if (!endpoint.startsWith('https://') || endpoint.length > 3000) return json({ error: 'INVALID_ENDPOINT' }, 400)
    const { error } = await server.from('delivery_push_subscriptions')
      .update({ active: false, updated_at: new Date().toISOString() })
      .eq('user_id', authData.user.id).eq('endpoint', endpoint)
    if (error) return json({ error: 'SUBSCRIPTION_REMOVE_FAILED' }, 500)
    return json({ ok: true, status: 'removed' })
  }
  return json({ error: 'UNSUPPORTED_ACTION' }, 400)
})
