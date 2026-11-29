# Sequential rider assignment offers

`delivery-assignment-offer` implements time-limited offers. It does not automatically advance to the next candidate: a trusted dispatcher must request the candidate list and create the next offer after a rejection or expiry. This keeps route/vehicle checks and the operator's oversight in the loop.

## Actions

All requests are `POST` with a Supabase JWT and JSON body.

- `create`: operator/admin only. `{ "action":"create", "offerId":"UUID", "orderId":"...", "riderId":"...", "ttlSeconds":45 }`
- `accept`: rider only, own membership only. `{ "action":"accept", "offerId":"UUID" }`
- `reject`: rider only, own membership only. `{ "action":"reject", "offerId":"UUID", "reason":"..." }`
- `expire`: operator/admin only. `{ "action":"expire", "offerId":"UUID" }`

TTL is restricted to 10–300 seconds. A single pending offer is allowed per order. A rider can have only one unexpired pending offer at a time; the rider presence row is locked during offer creation to serialize that check.

## Atomic acceptance

The response RPC locks the offer, verifies ownership and expiry, then locks the order. It rechecks that the order remains ready/unassigned and that the rider has fewer than two live assignments. Acceptance locks the rider-presence row as well as the offer and order, serializing simultaneous accepts across different orders for the same rider. It rechecks the active-order ceiling, then creates the assignment and changes the order to `assigned` in the same transaction. Competing or stale responses cannot win after the offer ceases to be pending.

Rejection leaves the customer order in `ready`; expiry also leaves it ready. Neither action cancels the customer order.

## Operational boundary

This module does not send push notifications, run a background expiry scheduler, or automatically offer to the next candidate. The dispatcher must deliver the offer to the rider app, invoke `expire` after the deadline, then re-run `delivery-next-candidates` and create the next offer. Push delivery and a trusted scheduled worker are separate integrations.

## Development deployment

Apply migrations `202611280001`, `202611280002`, then `202611280003` to a dedicated development Supabase project. Deploy `delivery-assignment-offer` with JWT verification enabled and keep `SUPABASE_SERVICE_ROLE_KEY` only in Edge Function secrets. No remote project has been changed by this code increment.
