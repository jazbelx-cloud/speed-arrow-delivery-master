# Transactional dispatch core

This development increment adds an authoritative PostgreSQL model and an authenticated Edge Function for assignment and rider rejection.

## New database objects

- `delivery_orders`: authoritative order status, assigned rider and optimistic version.
- `delivery_rider_presence`: online/availability state used during assignment.
- `delivery_order_assignments`: assignment lifecycle with a partial unique index preventing two live assignments for one order.
- `delivery_dispatch_commands`: command UUID idempotency ledger.
- `delivery_dispatch_audit`: immutable-style decision trail for assignment and release actions.

All five tables have RLS enabled. Direct `anon` and `authenticated` table privileges are revoked. Mutations happen only through narrowly scoped functions in the `public` schema with `SECURITY INVOKER` and execute privileges restricted exclusively to `service_role`, invoked by the server-side Edge Function.

## Edge Function

`delivery-dispatch-command` requires a valid Supabase JWT. It loads the caller's active membership and allows:

- `action: "assign"` only to `operator` or `admin` memberships.
- `action: "reject"` only to an active `rider` membership.

The service-role credential is read only from Edge Function environment variables. The Edge Function passes the verified user UUID to a `SECURITY INVOKER` RPC; only `service_role` has execute permission. The RPC runs as `service_role`, so it can mutate the RLS-protected tables without bypassing policy through a `SECURITY DEFINER` function. Do not expose the service key in browser code.

## Transaction guarantees

Assignment locks the order and rider-presence rows, checks order eligibility, active rider identity, and the maximum of two live assignments, then writes the assignment, order state, command result and audit row in one database transaction.

Rider rejection locks the order, verifies that the authenticated rider owns the active assignment, marks that assignment rejected, and returns the customer order to `ready` with no assigned rider. It never cancels the customer order. This migration intentionally does not choose the next rider; automated candidate search and notification are a later increment.

The command UUID makes retries by the same actor idempotent. A reused command UUID by another actor is not treated as that actor's prior result.

## Important integration boundary

This increment is code-only. It has **not** been deployed to Supabase, and no remote schema has been changed. The current static browser demo is not yet wired to this Edge Function. The migration must be reviewed and tested in a dedicated development Supabase project before any production rollout.

## Deployment order (development only)

1. Review the migration and confirm the project is dedicated to Delivery development.
2. Apply migration `202611280002_delivery_transactional_dispatch.sql` after the identity migration.
3. Deploy `delivery-dispatch-command` with JWT verification enabled.
4. Set Supabase project URL, anon key and service-role secret as Edge Function secrets; never add the service secret to frontend env vars.
5. Add test users and memberships for operator, admin and rider; seed test orders and rider presence.
6. Run database-level RLS and concurrency tests before wiring the UI.

## Known limits

- The initial rider capacity ceiling is two live assignments, matching the current operating rule.
- This RPC does not calculate route compatibility, delivery load or ETA; those checks must be part of the dispatch approval path before a real assignment.
- Rejection returns the order to the ready queue but does not yet automatically select the next candidate.
- No push notifications, realtime subscriptions or GPS tracking are enabled here.
