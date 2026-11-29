-- SPEED ARROW / DELIVERY MASTER: authenticated identity + idempotent event intake.
-- Apply only to a dedicated development Supabase project after reviewing the schema.
create table if not exists public.delivery_memberships (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('operator','admin','rider')),
  rider_id text unique,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rider_membership_requires_rider_id check ((role = 'rider' and rider_id is not null) or (role <> 'rider' and rider_id is null))
);

create table if not exists public.delivery_sync_events (
  id bigint generated always as identity primary key,
  event_id text not null unique check (length(event_id) between 8 and 180),
  event_type text not null check (event_type in ('order.assigned','rider.assignment.accepted','rider.assignment.rejected','order.status.changed')),
  aggregate_id text not null check (length(aggregate_id) between 1 and 120),
  actor_user_id uuid not null references auth.users(id),
  actor_role text not null check (actor_role in ('operator','admin','rider')),
  actor_rider_id text,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  payload jsonb not null default '{}'::jsonb check (jsonb_typeof(payload) = 'object'),
  constraint rider_actor_has_rider_id check (actor_role <> 'rider' or actor_rider_id is not null)
);
create index if not exists delivery_sync_events_aggregate_received_idx
  on public.delivery_sync_events (aggregate_id, received_at desc);
create index if not exists delivery_sync_events_actor_received_idx
  on public.delivery_sync_events (actor_user_id, received_at desc);

alter table public.delivery_memberships enable row level security;
alter table public.delivery_sync_events enable row level security;

revoke all on table public.delivery_memberships from anon, authenticated;
revoke all on table public.delivery_sync_events from anon, authenticated;
grant select on table public.delivery_memberships to authenticated;
grant select, insert on table public.delivery_sync_events to service_role;

 drop policy if exists "members can read own delivery membership" on public.delivery_memberships;
create policy "members can read own delivery membership"
  on public.delivery_memberships for select to authenticated
  using ((select auth.uid()) = user_id);

-- No client-facing policies or grants are created for delivery_sync_events.
-- Only the server-side Edge Function's service-role client may insert events.
