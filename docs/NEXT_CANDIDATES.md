# Preliminary reassignment candidate endpoint

`delivery-next-candidates` is a server-side, read-only candidate shortlist for an order returned to `ready` after a rider rejection.

## Rules

- Requires a valid Supabase JWT and an active `operator` or `admin` membership.
- Requires the order to exist, be `ready`, and have no assigned rider.
- Excludes the rider ID supplied as `excludedRiderId` (normally the rider who rejected).
- Considers active rider presences in `available` or `busy` state with an active `rider` membership.
- Counts live `active` and `accepted` assignments; filters out riders with two or more.
- Ranks remaining candidates by fewer active assignments, then stable rider ID.
- Returns `requiresOperatorApproval: true`; it never creates an assignment or notification.

## Deliberate safety boundary

This is a preliminary workload shortlist, not a dispatch decision. The current authoritative schema does not yet provide verified vehicle payload capacity, rider GPS freshness, route compatibility, ETA, preparation timing, or delivery time windows. The endpoint explicitly lists those checks as excluded. Do not auto-assign from this response. The operator must verify route/vehicle compatibility and then submit a fresh `assign` command through `delivery-dispatch-command`, whose transaction rechecks order and rider availability.

## Deploy (development only)

Deploy as an additional Edge Function after applying the identity and transactional-dispatch migrations to a dedicated development Supabase project. Keep JWT verification enabled and the service-role key only in Edge Function secrets. No remote project was modified by this code increment.
