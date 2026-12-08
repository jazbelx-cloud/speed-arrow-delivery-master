import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'
import webpush from 'npm:web-push@3.6.7'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})
const constantTimeEqual = (a: string, b: string) => {
  if (!a || a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405)
  const url = Deno.env.get('SUPABASE_URL')
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !service) return json({ error: 'SERVER_NOT_CONFIGURED' }, 500)

  const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  let { data: config, error: configError } = await db.rpc('speed_arrow_get_push_config')
  if (configError) return json({ error: 'WORKER_CONFIG_LOOKUP_FAILED' }, 500)
  const expected = String(config?.worker_secret || '')
  const supplied = req.headers.get('x-dispatch-worker-secret') || ''
  if (expected.length < 32 || !constantTimeEqual(expected, supplied)) return json({ error: 'UNAUTHORIZED_WORKER' }, 401)

  let vapidPublic = String(config?.vapid_public_key || '')
  let vapidPrivate = String(config?.vapid_private_key || '')
  const vapidSubject = String(config?.vapid_subject || '')
  if (!vapidSubject.startsWith('mailto:')) return json({ error: 'VAPID_SUBJECT_NOT_CONFIGURED' }, 503)
  if (!vapidPublic || !vapidPrivate) {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey)
    const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
    const fromB64Url = (value: string) => Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/') + '='.repeat((4-value.length%4)%4)), c => c.charCodeAt(0))
    const toB64Url = (value: Uint8Array) => btoa(String.fromCharCode(...value)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_')
    if (!publicJwk.x || !publicJwk.y || !privateJwk.d) return json({ error: 'VAPID_KEY_GENERATION_FAILED' }, 500)
    const publicBytes = new Uint8Array(65)
    publicBytes[0] = 4
    publicBytes.set(fromB64Url(publicJwk.x), 1)
    publicBytes.set(fromB64Url(publicJwk.y), 33)
    vapidPublic = toB64Url(publicBytes)
    vapidPrivate = toB64Url(fromB64Url(privateJwk.d))
    const { error: saveKeyError } = await db.rpc('speed_arrow_store_vapid_keys', {
      p_public_key: vapidPublic,
      p_private_key: vapidPrivate,
    })
    if (saveKeyError) return json({ error: 'VAPID_KEY_PERSIST_FAILED' }, 500)
    const refreshed = await db.rpc('speed_arrow_get_push_config')
    if (refreshed.error) return json({ error: 'WORKER_CONFIG_REFRESH_FAILED' }, 500)
    config = refreshed.data
    vapidPublic = String(config?.vapid_public_key || '')
    vapidPrivate = String(config?.vapid_private_key || '')
  }
  if (!vapidPublic || !vapidPrivate) return json({ error: 'VAPID_NOT_CONFIGURED' }, 503)
  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate)

  const runKey = crypto.randomUUID()
  const { error: runInsertError } = await db.from('delivery_worker_runs').insert({ run_key: runKey })
  if (runInsertError) return json({ error: 'WORKER_RUN_START_FAILED' }, 500)

  let expiredOffers = 0
  let pushesSent = 0
  let pushesFailed = 0
  let queuedNotifications = 0

  try {
    const now = new Date().toISOString()
    const { data: expiredRows, error: expiryError } = await db.from('delivery_assignment_offers')
      .select('order_id').eq('offer_status', 'pending').lte('expires_at', now)
      .order('expires_at', { ascending: true }).limit(100)
    if (expiryError) throw new Error('OFFER_EXPIRY_LOOKUP_FAILED')

    const orderIds = [...new Set((expiredRows || []).map((row: { order_id: string }) => row.order_id))]
    for (const orderId of orderIds) {
      const { data, error } = await db.rpc('dispatch_next_delivery_offer', {
        p_order_id: orderId,
        p_ttl_seconds: 120,
      })
      if (error) throw new Error('OFFER_ADVANCE_FAILED')
      if (data?.ok) expiredOffers++
    }

    await db.from('delivery_notifications').update({
      status: 'pending', updated_at: new Date().toISOString(),
    }).eq('status', 'processing').lt('updated_at', new Date(Date.now() - 5 * 60 * 1000).toISOString())

    const { count } = await db.from('delivery_notifications').select('id', { count: 'exact', head: true })
      .gte('created_at', new Date(Date.now() - 60 * 1000).toISOString())
    queuedNotifications = count || 0

    const { data: pending, error: pendingError } = await db.from('delivery_notifications')
      .select('id,user_id,title,body,data,attempts')
      .eq('status', 'pending').order('created_at', { ascending: true }).limit(100)
    if (pendingError) throw new Error('PENDING_NOTIFICATION_LOOKUP_FAILED')

    for (const notification of pending || []) {
      const { data: claimed } = await db.from('delivery_notifications')
        .update({ status: 'processing', updated_at: new Date().toISOString() })
        .eq('id', notification.id).eq('status', 'pending').select('id').maybeSingle()
      if (!claimed) continue

      const { data: subscriptions, error: subscriptionError } = await db.from('delivery_push_subscriptions')
        .select('id,endpoint,p256dh,auth_secret')
        .eq('user_id', notification.user_id).eq('active', true)
      if (subscriptionError) {
        pushesFailed++
        await db.from('delivery_notifications').update({
          status: 'failed', attempts: (notification.attempts || 0) + 1,
          last_error: 'SUBSCRIPTION_LOOKUP_FAILED', updated_at: new Date().toISOString(),
        }).eq('id', notification.id)
        continue
      }
      if (!subscriptions?.length) {
        // A rider without any active Push endpoint must not remain eligible for new offers.
        await db.from('riders').update({
          availability_status: 'offline', updated_at: new Date().toISOString(),
        }).eq('user_id', notification.user_id).eq('availability_status', 'available')
        await db.from('delivery_notifications').update({
          status: 'no_subscription', attempts: (notification.attempts || 0) + 1,
          last_error: 'RIDER_HAS_NO_ACTIVE_PUSH_SUBSCRIPTION',
          updated_at: new Date().toISOString(),
        }).eq('id', notification.id)
        continue
      }

      let sentAny = false
      for (const sub of subscriptions) {
        try {
          const payloadData = notification.data && typeof notification.data === 'object'
            ? notification.data as Record<string, unknown>
            : {}
          // Keep notification metadata both nested and at the top level.
          // Older service workers read url/order identifiers from the top level.
          await webpush.sendNotification({
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth_secret },
          }, JSON.stringify({
            ...payloadData,
            title: notification.title,
            body: notification.body,
            data: payloadData,
          }))
          sentAny = true
          pushesSent++
        } catch (error) {
          pushesFailed++
          const statusCode = (error as { statusCode?: number })?.statusCode
          if (statusCode === 404 || statusCode === 410) {
            await db.from('delivery_push_subscriptions').update({ active: false }).eq('id', sub.id)
          }
        }
      }
      const attempts = (notification.attempts || 0) + 1
      await db.from('delivery_notifications').update({
        status: sentAny ? 'sent' : attempts < 5 ? 'pending' : 'failed',
        attempts,
        updated_at: new Date().toISOString(),
        sent_at: sentAny ? new Date().toISOString() : null,
        last_error: sentAny ? null : 'ALL_PUSH_DELIVERIES_FAILED',
      }).eq('id', notification.id)
      if (!sentAny && attempts >= 5) {
        // After exhausting retries, stop dispatching new work to this unreachable device.
        await db.from('riders').update({
          availability_status: 'offline', updated_at: new Date().toISOString(),
        }).eq('user_id', notification.user_id).eq('availability_status', 'available')
      }
    }

    await db.from('delivery_worker_runs').update({
      finished_at: new Date().toISOString(), expired_offers: expiredOffers,
      notifications_queued: queuedNotifications, pushes_sent: pushesSent,
      pushes_failed: pushesFailed, status: 'completed',
    }).eq('run_key', runKey)
    return json({ ok: true, runKey, expiredOffers, queuedNotifications, pushesSent, pushesFailed })
  } catch (_error) {
    await db.from('delivery_worker_runs').update({
      finished_at: new Date().toISOString(), expired_offers: expiredOffers,
      notifications_queued: queuedNotifications, pushes_sent: pushesSent,
      pushes_failed: pushesFailed, status: 'failed', error: 'WORKER_EXECUTION_FAILED',
    }).eq('run_key', runKey)
    return json({ error: 'WORKER_EXECUTION_FAILED', runKey }, 500)
  }
})
