-- SPEED ARROW live rider locations. Additive; no delivery/order/finance rows are changed.
create table if not exists public.rider_live_locations (
  rider_id uuid primary key references public.riders(id) on delete cascade,
  organization_id uuid not null,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_meters double precision not null check (accuracy_meters between 0 and 1000),
  heading_degrees double precision check (heading_degrees is null or heading_degrees between 0 and 360),
  speed_meters_per_second double precision check (speed_meters_per_second is null or speed_meters_per_second >= 0),
  captured_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index if not exists rider_live_locations_org_updated_idx
  on public.rider_live_locations (organization_id, updated_at desc);
alter table public.rider_live_locations enable row level security;
revoke all on table public.rider_live_locations from public, anon, authenticated;
grant select, insert, update, delete on table public.rider_live_locations to service_role;
comment on table public.rider_live_locations is
  'Latest GPS fix per rider. All browser access is mediated by the authenticated rider-location Edge Function; stale fixes are not shown as live.';
