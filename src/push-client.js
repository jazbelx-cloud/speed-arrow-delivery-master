/**
 * Web Push registration helper.
 * Call with an authenticated Supabase client and the VAPID public key.
 * Requires HTTPS (localhost is allowed by browsers).
 */
const decodeBase64Url = (value) => {
  const padded = value + '='.repeat((4 - value.length % 4) % 4)
  const base64 = padded.replace(/-/g,'+').replace(/_/g,'/')
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

export async function enableDeliveryPush({ supabase, vapidPublicKey }) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('PUSH_NOT_SUPPORTED')
  }
  if (!supabase || !vapidPublicKey) throw new Error('PUSH_CONFIGURATION_REQUIRED')
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') throw new Error('PUSH_PERMISSION_NOT_GRANTED')
  const registration = await navigator.serviceWorker.register('./service-worker.js')
  await navigator.serviceWorker.ready
  let subscription = await registration.pushManager.getSubscription()
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: decodeBase64Url(vapidPublicKey),
    })
  }
  const { data: sessionData } = await supabase.auth.getSession()
  if (!sessionData?.session?.access_token) throw new Error('AUTHENTICATION_REQUIRED')
  const { data, error } = await supabase.functions.invoke('delivery-push-subscription', {
    body: { action:'save', subscription:subscription.toJSON(), userAgent:navigator.userAgent },
  })
  if (error || !data?.ok) throw new Error('PUSH_SUBSCRIPTION_SAVE_FAILED')
  return { enabled:true, endpoint:subscription.endpoint }
}

export async function disableDeliveryPush({ supabase }) {
  const registration = await navigator.serviceWorker.getRegistration('./service-worker.js')
  const subscription = await registration?.pushManager.getSubscription()
  if (!subscription) return { enabled:false }
  const endpoint = subscription.endpoint
  const { error } = await supabase.functions.invoke('delivery-push-subscription', {
    body: { action:'remove', endpoint },
  })
  if (error) throw new Error('PUSH_SUBSCRIPTION_REMOVE_FAILED')
  await subscription.unsubscribe()
  return { enabled:false }
}
