-- SPEED ARROW: sequential, time-limited rider offers.
-- Development migration only. Apply after 202611280001 and 202611280002.
-- All mutations are SECURITY INVOKER service-role RPCs called by a JWT-verifying Edge Function.

create table if not exists public.delivery_assignment_offers (
  offer_id uuid primary key,
  order_id text not null references public.delivery_orders(order_id),
  rider_id text not null references public.delivery_rider_presence(rider_id),
  status text not null check (status in ('pending','accepted','rejected','expired','cancelled')),
  offered_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  responded_at timestamptz,
  response_reason text,
  constraint offer_expiry_after_creation check (expires_at > created_at)
);
create unique index if not exists delivery_one_pending_offer_per_order
  on public.delivery_assignment_offers(order_id) where status = 'pending';
create index if not exists delivery_offers_rider_inbox_idx
  on public.delivery_assignment_offers(rider_id,status,expires_at);

alter table public.delivery_assignment_offers enable row level security;
revoke all on public.delivery_assignment_offers from public, anon, authenticated;
grant select, insert, update, delete on public.delivery_assignment_offers to service_role;

create or replace function public.delivery_create_assignment_offer(
  p_offer_id uuid, p_order_id text, p_rider_id text,
  p_actor_user_id uuid, p_ttl_seconds integer default 45
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_role text;
  v_order public.delivery_orders%rowtype;
  v_presence public.delivery_rider_presence%rowtype;
  v_active_count integer;
  v_pending uuid;
  v_result jsonb;
begin
  select role into v_role from public.delivery_memberships
    where user_id = p_actor_user_id and active = true;
  if v_role is null or v_role not in ('operator','admin') then
    raise exception using errcode='42501', message='DISPATCH_PERMISSION_REQUIRED';
  end if;
  if p_ttl_seconds < 10 or p_ttl_seconds > 300 then
    raise exception using errcode='22023', message='INVALID_OFFER_TTL';
  end if;
  select * into v_order from public.delivery_orders
    where order_id = p_order_id for update;
  if not found then raise exception using errcode='P0002', message='ORDER_NOT_FOUND'; end if;
  if v_order.status <> 'ready' or v_order.assigned_rider_id is not null then
    raise exception using errcode='55000', message='ORDER_NOT_IN_READY_QUEUE';
  end if;
  select offer_id into v_pending from public.delivery_assignment_offers
    where order_id = p_order_id and status='pending' and expires_at > now();
  if found then raise exception using errcode='55000', message='ORDER_ALREADY_HAS_PENDING_OFFER'; end if;
  -- Expire stale pending offer before creating a new one.
  update public.delivery_assignment_offers set status='expired', responded_at=now()
    where order_id=p_order_id and status='pending' and expires_at <= now();

  select * into v_presence from public.delivery_rider_presence
    where rider_id=p_rider_id for update;
  if not found or not v_presence.active or v_presence.availability='offline' then
    raise exception using errcode='55000', message='RIDER_NOT_AVAILABLE';
  end if;
  if not exists (select 1 from public.delivery_memberships
    where rider_id=p_rider_id and role='rider' and active=true) then
    raise exception using errcode='42501', message='RIDER_IDENTITY_INACTIVE';
  end if;
  select count(*) into v_active_count from public.delivery_order_assignments
    where rider_id=p_rider_id and status in ('active','accepted');
  if v_active_count >= 2 then raise exception using errcode='55000', message='RIDER_ACTIVE_ORDER_LIMIT'; end if;
  if exists (select 1 from public.delivery_assignment_offers
    where rider_id=p_rider_id and status='pending' and expires_at > now()) then
    raise exception using errcode='55000', message='RIDER_ALREADY_HAS_PENDING_OFFER';
  end if;

  insert into public.delivery_assignment_offers(
    offer_id,order_id,rider_id,status,offered_by,expires_at
  ) values (p_offer_id,p_order_id,p_rider_id,'pending',p_actor_user_id,
    now() + make_interval(secs => p_ttl_seconds));
  v_result := jsonb_build_object('ok',true,'offerId',p_offer_id,'orderId',p_order_id,
    'riderId',p_rider_id,'status','pending','expiresAt',now() + make_interval(secs => p_ttl_seconds));
  return v_result;
end;
$$;

create or replace function public.delivery_respond_assignment_offer(
  p_offer_id uuid, p_actor_user_id uuid, p_response text, p_reason text default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_rider_id text;
  v_offer public.delivery_assignment_offers%rowtype;
  v_order public.delivery_orders%rowtype;
  v_active_count integer;
  v_result jsonb;
begin
  select rider_id into v_rider_id from public.delivery_memberships
    where user_id=p_actor_user_id and role='rider' and active=true;
  if v_rider_id is null then raise exception using errcode='42501', message='RIDER_PERMISSION_REQUIRED'; end if;
  if p_response not in ('accept','reject') then
    raise exception using errcode='22023', message='INVALID_OFFER_RESPONSE';
  end if;

  select * into v_offer from public.delivery_assignment_offers
    where offer_id=p_offer_id for update;
  if not found then raise exception using errcode='P0002', message='OFFER_NOT_FOUND'; end if;
  if v_offer.rider_id is distinct from v_rider_id then
    raise exception using errcode='42501', message='OFFER_NOT_OWNED';
  end if;
  if v_offer.status <> 'pending' then
    raise exception using errcode='55000', message='OFFER_NOT_PENDING';
  end if;
  if v_offer.expires_at <= now() then
    update public.delivery_assignment_offers set status='expired',responded_at=now()
      where offer_id=p_offer_id;
    return jsonb_build_object('ok',false,'offerId',p_offer_id,'status','expired','code','OFFER_EXPIRED');
  end if;

  select * into v_order from public.delivery_orders
    where order_id=v_offer.order_id for update;
  if not found or v_order.status <> 'ready' or v_order.assigned_rider_id is not null then
    update public.delivery_assignment_offers set status='cancelled',responded_at=now()
      where offer_id=p_offer_id;
    return jsonb_build_object('ok',false,'offerId',p_offer_id,'status','cancelled','code','ORDER_NO_LONGER_AVAILABLE');
  end if;

  if p_response='reject' then
    update public.delivery_assignment_offers set status='rejected',responded_at=now(),
      response_reason=left(coalesce(p_reason,''),500) where offer_id=p_offer_id;
    return jsonb_build_object('ok',true,'offerId',p_offer_id,'orderId',v_offer.order_id,
      'status','rejected','orderStatus','ready');
  end if;

  -- Serialize simultaneous acceptances for the same rider across different orders.
  perform 1 from public.delivery_rider_presence
    where rider_id=v_rider_id and active=true and availability <> 'offline'
    for update;
  if not found then raise exception using errcode='55000', message='RIDER_NOT_AVAILABLE'; end if;
  select count(*) into v_active_count from public.delivery_order_assignments
    where rider_id=v_rider_id and status in ('active','accepted');
  if v_active_count >= 2 then
    raise exception using errcode='55000', message='RIDER_ACTIVE_ORDER_LIMIT';
  end if;
  insert into public.delivery_order_assignments(order_id,rider_id,status,assigned_by)
    values (v_offer.order_id,v_rider_id,'accepted',v_offer.offered_by);
  update public.delivery_orders set status='assigned',assigned_rider_id=v_rider_id,
    version=version+1,updated_at=now() where order_id=v_offer.order_id;
  update public.delivery_assignment_offers set status='accepted',responded_at=now()
    where offer_id=p_offer_id;
  update public.delivery_assignment_offers set status='cancelled',responded_at=now()
    where order_id=v_offer.order_id and offer_id<>p_offer_id and status='pending';
  v_result := jsonb_build_object('ok',true,'offerId',p_offer_id,'orderId',v_offer.order_id,
    'riderId',v_rider_id,'status','accepted','orderStatus','assigned');
  return v_result;
end;
$$;

create or replace function public.delivery_expire_assignment_offer(
  p_offer_id uuid, p_actor_user_id uuid
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_role text;
  v_offer public.delivery_assignment_offers%rowtype;
begin
  select role into v_role from public.delivery_memberships
    where user_id=p_actor_user_id and active=true;
  if v_role is null or v_role not in ('operator','admin') then
    raise exception using errcode='42501', message='DISPATCH_PERMISSION_REQUIRED';
  end if;
  select * into v_offer from public.delivery_assignment_offers
    where offer_id=p_offer_id for update;
  if not found then raise exception using errcode='P0002', message='OFFER_NOT_FOUND'; end if;
  if v_offer.status='pending' and v_offer.expires_at <= now() then
    update public.delivery_assignment_offers set status='expired',responded_at=now()
      where offer_id=p_offer_id;
    return jsonb_build_object('ok',true,'offerId',p_offer_id,'status','expired','orderId',v_offer.order_id);
  end if;
  return jsonb_build_object('ok',false,'offerId',p_offer_id,'status',v_offer.status,
    'code','OFFER_NOT_EXPIRED_OR_NOT_PENDING');
end;
$$;

revoke all on function public.delivery_create_assignment_offer(uuid,text,text,uuid,integer) from public,anon,authenticated;
revoke all on function public.delivery_respond_assignment_offer(uuid,uuid,text,text) from public,anon,authenticated;
revoke all on function public.delivery_expire_assignment_offer(uuid,uuid) from public,anon,authenticated;
grant execute on function public.delivery_create_assignment_offer(uuid,text,text,uuid,integer) to service_role;
grant execute on function public.delivery_respond_assignment_offer(uuid,uuid,text,text) to service_role;
grant execute on function public.delivery_expire_assignment_offer(uuid,uuid) to service_role;

comment on table public.delivery_assignment_offers is
  'Sequential time-limited offers. A single pending offer per order; acceptance locks offer and order and creates assignment atomically.';
