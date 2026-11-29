# Automatic offer progression and push notifications

## What now exists in code

- `delivery-assignment-offer`: creates, accepts, rejects and manually expires offers.
- `delivery-offer-queue`: lets an authenticated operator/admin save an ordered list of *reviewed* next candidates.
- `delivery-dispatch-worker`: a secret-authenticated scheduled worker. It expires offers, advances to the next candidate whose route and vehicle checks were explicitly attested, queues notifications and delivers Web Push.
- `delivery-push-subscription`: stores/removes the authenticated user's browser push subscription.
- `service-worker.js` and `src/push-client.js`: browser-side Web Push registration and notification display.

## Candidate queue safety contract

The operator must submit each next candidate with:
- `routeVerified: true` and positive `distanceMeters`, `durationSeconds`, `routeProvider`;
- `vehicleVerified: true`, `vehicleId`, positive `vehicleCapacityUnits` and `orderLoadUnits <= vehicleCapacityUnits`.

These values are an operator attestation of evidence reviewed in the dispatch console, not GPS or route data fabricated by the worker. The queue endpoint rejects missing or inconsistent evidence. The worker rechecks rider identity, online/active state, active-order limit and pending offers before creating the next offer. If a candidate fails those server-side checks it is skipped. If the queue is exhausted, operators/admins receive an intervention notification.

The first offer is still created explicitly using `delivery-assignment-offer` (`action=create`). Save the remaining ordered candidates using `delivery-offer-queue`; the worker will advance through them after each expiry. A rejection leaves the order in the ready queue and immediately invokes the same candidate advancement RPC after the rejection is recorded. Expiry invokes that RPC from the scheduled worker.

## Push setup

1. Generate VAPID keys with a trusted Web Push tool (`npx web-push generate-vapid-keys`).
2. Configure Edge Function secrets: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (a real operations mailto URL), and `DISPATCH_WORKER_SECRET` (at least 32 random characters).
3. Configure the app with the VAPID public key and an authenticated Supabase client, then call `enableDeliveryPush({supabase, vapidPublicKey})` from `src/push-client.js` in response to a user click.
4. Serve the app over HTTPS (or localhost during development). Browser notification permission must be granted by the user.

The private VAPID key and worker secret must never be shipped to the browser.

## Scheduler setup

1. Apply migrations 001–004 to a dedicated development Supabase project.
2. Deploy `delivery-assignment-offer`, `delivery-offer-queue`, `delivery-push-subscription`, and `delivery-dispatch-worker`.
3. Set the secrets listed above.
4. Enable `pg_cron`, `pg_net`, and Vault in the Supabase Dashboard.
5. Review and run `supabase/cron/schedule-dispatch-worker.sql` after replacing placeholders with the project URL and a strong worker secret. The SQL stores both values in Vault and invokes the worker every minute.
6. Inspect `cron.job_run_details` and `delivery_worker_runs` after test offers expire.

## Important boundaries

- No Supabase project has been linked, migrated, or deployed by this code change.
- The worker advances only through candidates the operator explicitly queued with route and vehicle verification evidence. It does not invent GPS, ETA or vehicle capacity.
- Push delivery depends on browser support, HTTPS, user permission, valid VAPID secrets and an active subscription.
- Rejection-to-next-offer automation is not yet wired into the worker; the customer order remains ready and the operator receives the existing rejection notification. The next increment will unify rejection and expiry into the same advancement routine.
- A scheduled job runs once per minute; offer TTL can be shorter than the schedule interval. The effective expiry response can therefore be delayed by up to roughly one scheduler interval plus execution time.
