import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { status: 200, headers: {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  } })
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

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return json({ error: 'INVALID_JSON' }, 400) }
  const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  // The production schema uses organization_memberships (not the removed
  // delivery_memberships table). Bind the active rider membership to the
  // rider's own organization before allowing this device to register.
  const { data: rider, error: riderError } = await admin.from('riders')
    .select('id,organization_id,onboarding_status').eq('user_id', authData.user.id).maybeSingle()
  if (riderError) return json({ error: 'RIDER_LOOKUP_FAILED' }, 500)
  if (!rider || rider.onboarding_status !== 'approved') return json({ error: 'RIDER_NOT_APPROVED' }, 403)
  const { data: membership, error: membershipError } = await admin.from('organization_memberships')
    .select('id').eq('organization_id', rider.organization_id)
    .eq('user_id', authData.user.id).eq('role', 'rider').eq('status', 'active').maybeSingle()
  if (membershipError) return json({ error: 'MEMBERSHIP_LOOKUP_FAILED' }, 500)
  if (!membership) return json({ error: 'MEMBERSHIP_INACTIVE' }, 403)

  if (body.action === 'save') {
    const token = typeof body.token === 'string' ? body.token.trim() : ''
    if (token.length < 80 || token.length > 4096 || /\s/.test(token)) return json({ error: 'INVALID_FCM_TOKEN' }, 400)
    const { data: existingToken, error: existingTokenError } = await admin.from('delivery_fcm_tokens')
      .select('user_id').eq('token', token).maybeSingle()
    if (existingTokenError) return json({ error: 'FCM_TOKEN_LOOKUP_FAILED' }, 500)
    if (existingToken && existingToken.user_id !== authData.user.id) return json({ error: 'FCM_TOKEN_ALREADY_BOUND' }, 409)
    const { error } = await admin.from('delivery_fcm_tokens').upsert({
      user_id: authData.user.id,
      token,
      platform: 'android',
      app_id: 'com.jazbelx.speedarrow.rider',
      active: true,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'token' })
    if (error) return json({ error: 'FCM_TOKEN_SAVE_FAILED' }, 500)
    return json({ ok: true, status: 'registered' })
  }

  if (body.action === 'remove') {
    const token = typeof body.token === 'string' ? body.token.trim() : ''
    if (token.length < 80 || token.length > 4096) return json({ error: 'INVALID_FCM_TOKEN' }, 400)
    const { error } = await admin.from('delivery_fcm_tokens').update({
      active: false, updated_at: new Date().toISOString(),
    }).eq('user_id', authData.user.id).eq('token', token)
    if (error) return json({ error: 'FCM_TOKEN_REMOVE_FAILED' }, 500)
    return json({ ok: true, status: 'removed' })
  }
  return json({ error: 'UNSUPPORTED_ACTION' }, 400)
})
