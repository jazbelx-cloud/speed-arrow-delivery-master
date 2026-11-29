-- SPEED ARROW: push subscriptions + notification outbox + worker audit.
-- Apply after migrations 001-003 in a dedicated development project.

create table if not exists public.delivery_push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth_secret text not null,
  user_agent text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists delivery_push_subscriptions_user_active_idx
  on public.delivery_push_subscriptions(user_id,active);

create table if not exists public.delivery_notifications (
  id bigint generated always as identity primary key,
  notification_key text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null check (category in ('offer_expired','offer_rejected','offer_accepted','dispatch_attention')),
  title text not null,
  body text not null,
  data jsonb not null default '{}'::jsonb check (jsonb_typeof(data)='object'),
  status text not null default 'pending' check (status in ('pending','processing','sent','no_subscription','failed')),
  updated_at timestamptz not null default now(),
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists delivery_notifications_pending_idx
  on public.delivery_notifications(status,created_at) where status='pending';

create table if not exists public.delivery_worker_runs (
  id bigint generated always as identity primary key,
  run_key text not null unique,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  expired_offers integer not null default 0,
  notifications_queued integer not null default 0,
  pushes_sent integer not null default 0,
  pushes_failed integer not null default 0,
  status text not null default 'running' check (status in ('running','completed','failed')),
  error text
);

alter table public.delivery_push_subscriptions enable row level security;
alter table public.delivery_notifications enable row level security;
alter table public.delivery_worker_runs enable row level security;
revoke all on public.delivery_push_subscriptions,public.delivery_notifications,public.delivery_worker_runs
  from public,anon,authenticated;
grant select,insert,update,delete on public.delivery_push_subscriptions,
  public.delivery_notifications,public.delivery_worker_runs to service_role;

-- RLS remains enabled with no client policies. All access goes through JWT-verifying
-- Edge Functions and the server-side service role.


alter table public.delivery_assignment_offers add column if not exists advanced_at timestamptz;

-- Operator-reviewed candidate sequence. The dispatcher may auto-advance only
-- through candidates explicitly attested for both vehicle and route checks.
create table if not exists public.delivery_assignment_candidate_queue (
  id bigint generated always as identity primary key,
  order_id text not null references public.delivery_orders(order_id),
  rider_id text not null references public.delivery_rider_presence(rider_id),
  position integer not null check (position > 0),
  created_by uuid not null references auth.users(id),
  route_verified boolean not null default false,
  vehicle_verified boolean not null default false,
  evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence)='object'),
  status text not null default 'queued' check (status in ('queued','offered','accepted','rejected','expired','skipped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(order_id,position),
  unique(order_id,rider_id)
);
create index if not exists delivery_candidate_queue_next_idx
  on public.delivery_assignment_candidate_queue(order_id,status,position);
alter table public.delivery_assignment_candidate_queue enable row level security;
revoke all on public.delivery_assignment_candidate_queue from public,anon,authenticated;
grant select,insert,update,delete on public.delivery_assignment_candidate_queue to service_role;

create or replace function public.delivery_advance_expired_offer(p_offer_id uuid)
returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_offer public.delivery_assignment_offers%rowtype;
  v_order public.delivery_orders%rowtype;
  v_candidate public.delivery_assignment_candidate_queue%rowtype;
  v_presence public.delivery_rider_presence%rowtype;
  v_active_count integer;
  v_user_id uuid;
  v_new_offer_id uuid;
  v_expiry timestamptz;
begin
  select * into v_offer from public.delivery_assignment_offers
    where offer_id=p_offer_id for update;
  if not found then return jsonb_build_object('ok',false,'code','OFFER_NOT_FOUND'); end if;
  if v_offer.advanced_at is not null then
    return jsonb_build_object('ok',false,'code','OFFER_ALREADY_ADVANCED');
  end if;
  if v_offer.status='pending' then
    if v_offer.expires_at > now() then
      return jsonb_build_object('ok',false,'code','OFFER_NOT_EXPIRED');
    end if;
    update public.delivery_assignment_offers set status='expired',responded_at=now(),advanced_at=now()
      where offer_id=p_offer_id;
    update public.delivery_assignment_candidate_queue set status='expired',updated_at=now()
      where order_id=v_offer.order_id and rider_id=v_offer.rider_id and status='offered';
  elsif v_offer.status='rejected' then
    update public.delivery_assignment_offers set advanced_at=now() where offer_id=p_offer_id;
  else
    return jsonb_build_object('ok',false,'code','OFFER_NOT_ADVANCEABLE');
  end if;

  select * into v_order from public.delivery_orders
    where order_id=v_offer.order_id for update;
  if not found or v_order.status <> 'ready' or v_order.assigned_rider_id is not null then
    update public.delivery_assignment_candidate_queue set status='skipped',updated_at=now()
      where order_id=v_offer.order_id and status='queued';
    return jsonb_build_object('ok',true,'status','order_unavailable','orderId',v_offer.order_id);
  end if;

  loop
    select * into v_candidate from public.delivery_assignment_candidate_queue
      where order_id=v_offer.order_id and status='queued'
        and route_verified=true and vehicle_verified=true
      order by position asc limit 1 for update skip locked;
    if not found then exit; end if;

    select * into v_presence from public.delivery_rider_presence
      where rider_id=v_candidate.rider_id for update;
    if not found or not v_presence.active or v_presence.availability='offline' then
      update public.delivery_assignment_candidate_queue set status='skipped',updated_at=now()
        where id=v_candidate.id;
      continue;
    end if;
    if not exists (select 1 from public.delivery_memberships
      where rider_id=v_candidate.rider_id and role='rider' and active=true) then
      update public.delivery_assignment_candidate_queue set status='skipped',updated_at=now()
        where id=v_candidate.id;
      continue;
    end if;
    select count(*) into v_active_count from public.delivery_order_assignments
      where rider_id=v_candidate.rider_id and status in ('active','accepted');
    if v_active_count >= 2 or exists (
      select 1 from public.delivery_assignment_offers
      where rider_id=v_candidate.rider_id and status='pending' and expires_at>now()
    ) then
      update public.delivery_assignment_candidate_queue set status='skipped',updated_at=now()
        where id=v_candidate.id;
      continue;
    end if;

    select user_id into v_user_id from public.delivery_memberships
      where rider_id=v_candidate.rider_id and role='rider' and active=true limit 1;
    v_new_offer_id := gen_random_uuid();
    v_expiry := now() + interval '45 seconds';
    insert into public.delivery_assignment_offers(
      offer_id,order_id,rider_id,status,offered_by,expires_at
    ) values (v_new_offer_id,v_offer.order_id,v_candidate.rider_id,'pending',v_offer.offered_by,v_expiry);
    update public.delivery_assignment_candidate_queue set status='offered',updated_at=now()
      where id=v_candidate.id;
    insert into public.delivery_notifications(
      notification_key,user_id,category,title,body,data,status
    ) values (
      'offer-created:'||v_new_offer_id::text||':'||v_user_id::text,
      v_user_id,'dispatch_attention','Nueva oferta de entrega',
      'Tienes una nueva oferta para el pedido '||v_offer.order_id||'. Responde antes de que venza.',
      jsonb_build_object('offerId',v_new_offer_id,'orderId',v_offer.order_id,'expiresAt',v_expiry,'action','open_rider_inbox'),
      'pending'
    ) on conflict(notification_key) do nothing;
    return jsonb_build_object('ok',true,'status','next_offer_created',
      'orderId',v_offer.order_id,'offerId',v_new_offer_id,'riderId',v_candidate.rider_id,
      'expiresAt',v_expiry,'position',v_candidate.position);
  end loop;

  for v_user_id in
    select user_id from public.delivery_memberships
      where active=true and role in ('operator','admin')
  loop
    insert into public.delivery_notifications(
      notification_key,user_id,category,title,body,data,status
    ) values (
      'dispatch-attention:'||v_offer.order_id||':'||v_user_id::text,
      v_user_id,'dispatch_attention','Pedido requiere intervención',
      'Se agotaron las ofertas verificadas para el pedido '||v_offer.order_id||'. Revisa nuevos candidatos.',
      jsonb_build_object('orderId',v_offer.order_id,'action','operator_review'),
      'pending'
    ) on conflict(notification_key) do nothing;
  end loop;
  return jsonb_build_object('ok',true,'status','candidate_queue_exhausted','orderId',v_offer.order_id);
end;
$$;
revoke all on function public.delivery_advance_expired_offer(uuid) from public,anon,authenticated;
grant execute on function public.delivery_advance_expired_offer(uuid) to service_role;

grant usage, select on sequence public.delivery_push_subscriptions_id_seq,
  public.delivery_notifications_id_seq, public.delivery_worker_runs_id_seq,
  public.delivery_assignment_candidate_queue_id_seq to service_role;
