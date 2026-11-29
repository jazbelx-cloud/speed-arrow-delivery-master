import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0'
import webpush from 'npm:web-push@3.6.7'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
})
const constantTimeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405)
  const expected = Deno.env.get('DISPATCH_WORKER_SECRET') ?? ''
  const supplied = req.headers.get('x-dispatch-worker-secret') ?? ''
  if (expected.length < 32 || !constantTimeEqual(expected, supplied)) return json({ error: 'UNAUTHORIZED_WORKER' }, 401)

  const url = Deno.env.get('SUPABASE_URL')
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const vapidPublic = Deno.env.get('VAPID_PUBLIC_KEY')
  const vapidPrivate = Deno.env.get('VAPID_PRIVATE_KEY')
  const vapidSubject = Deno.env.get('VAPID_SUBJECT') ?? 'mailto:operations@speedarrow.invalid'
  if (!url || !service || !vapidPublic || !vapidPrivate) return json({ error: 'WORKER_NOT_CONFIGURED' }, 500)

  const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate)

  const runKey = crypto.randomUUID()
  const { error: runInsertError } = await db.from('delivery_worker_runs').insert({ run_key: runKey })
  if (runInsertError) return json({ error: 'WORKER_RUN_START_FAILED' }, 500)

  let expiredOffers = 0
  let queuedNotifications = 0
  let pushesSent = 0
  let pushesFailed = 0

  try {
    const now = new Date().toISOString()
    const { data: expiredRows, error: expireLookupError } = await db.from('delivery_assignment_offers')
      .select('offer_id').eq('status','pending').lte('expires_at',now).order('expires_at',{ascending:true}).limit(100)
    if (expireLookupError) throw new Error('OFFER_EXPIRY_LOOKUP_FAILED')
    for (const row of expiredRows ?? []) {
      const { data: advance, error: advanceError } = await db.rpc('delivery_advance_expired_offer', {
        p_offer_id: row.offer_id,
      })
      if (advanceError) throw new Error('OFFER_ADVANCE_FAILED')
      if (advance?.ok) expiredOffers++
    }

    // Recover notifications left in processing by a crashed worker.
    await db.from('delivery_notifications').update({ status:'pending', updated_at:new Date().toISOString() })
      .eq('status','processing').lt('updated_at',new Date(Date.now()-5*60*1000).toISOString())

    const { data: pending, error: pendingError } = await db.from('delivery_notifications')
      .select('id,user_id,title,body,data,attempts').eq('status','pending').order('created_at',{ascending:true}).limit(100)
    if (pendingError) throw new Error('PENDING_NOTIFICATION_LOOKUP_FAILED')

    for (const notification of pending ?? []) {
      const { data: claimed } = await db.from('delivery_notifications')
        .update({ status:'processing', updated_at:new Date().toISOString() })
        .eq('id',notification.id).eq('status','pending').select('id').maybeSingle()
      if (!claimed) continue
      const { data: subscriptions, error: subError } = await db.from('delivery_push_subscriptions')
        .select('id,endpoint,p256dh,auth_secret').eq('user_id',notification.user_id).eq('active',true)
      if (subError) {
        pushesFailed++
        await db.from('delivery_notifications').update({ attempts: (notification.attempts ?? 0) + 1, last_error: 'SUBSCRIPTION_LOOKUP_FAILED', status: 'failed', updated_at:new Date().toISOString() }).eq('id',notification.id)
        continue
      }
      if (!subscriptions?.length) {
        await db.from('delivery_notifications').update({ status:'no_subscription', attempts:(notification.attempts ?? 0)+1, updated_at:new Date().toISOString() }).eq('id',notification.id)
        continue
      }
      let sentAny = false
      for (const sub of subscriptions) {
        try {
          await webpush.sendNotification({
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth_secret },
          }, JSON.stringify({ title: notification.title, body: notification.body, data: notification.data }))
          sentAny = true
          pushesSent++
        } catch (error) {
          pushesFailed++
          const statusCode = (error as { statusCode?: number })?.statusCode
          if (statusCode === 404 || statusCode === 410) {
            await db.from('delivery_push_subscriptions').update({ active:false }).eq('id',sub.id)
          }
        }
      }
      await db.from('delivery_notifications').update({
        status: sentAny ? 'sent' : 'failed',
        attempts: (notification.attempts ?? 0) + 1,
        updated_at:new Date().toISOString(),
        sent_at: sentAny ? new Date().toISOString() : null,
        last_error: sentAny ? null : 'ALL_PUSH_DELIVERIES_FAILED',
      }).eq('id',notification.id)
    }

    await db.from('delivery_worker_runs').update({
      finished_at:new Date().toISOString(), expired_offers:expiredOffers,
      notifications_queued:queuedNotifications, pushes_sent:pushesSent,
      pushes_failed:pushesFailed, status:'completed',
    }).eq('run_key',runKey)
    return json({ ok:true, runKey, expiredOffers, queuedNotifications, pushesSent, pushesFailed })
  } catch (_error) {
    await db.from('delivery_worker_runs').update({
      finished_at:new Date().toISOString(), expired_offers:expiredOffers,
      notifications_queued:queuedNotifications, pushes_sent:pushesSent,
      pushes_failed:pushesFailed, status:'failed', error:'WORKER_EXECUTION_FAILED',
    }).eq('run_key',runKey)
    return json({ error:'WORKER_EXECUTION_FAILED', runKey },500)
  }
})
