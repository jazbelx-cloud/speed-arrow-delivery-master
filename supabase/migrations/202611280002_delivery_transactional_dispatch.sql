-- DELIVERY MASTER / SPEED ARROW: authoritative transactional dispatch core.
-- Development migration only. Review and apply to a dedicated Supabase project first.
-- Mutations run through narrowly scoped public-schema SECURITY INVOKER RPCs;
-- only the server-side service_role may execute them. Browser roles cannot write
-- dispatch tables or execute the RPCs directly.

create table if not exists public.delivery_orders (
  order_id text primary key check (length(order_id) between 1 and 120),
  status text not null check (status in ('ready','assigned','picked_up','on_route','delivered','cancelled')),
  assigned_rider_id text,
  version integer not null default 1 check (version > 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.delivery_rider_presence (
  rider_id text primary key check (length(rider_id) between 1 and 120),
  availability text not null check (availability in ('available','busy','offline')),
  active boolean not null default true,
  updated_at timestamptz not null default now()
);

create table if not exists public.delivery_order_assignments (
  id bigint generated always as identity primary key,
  order_id text not null references public.delivery_orders(order_id),
  rider_id text not null references public.delivery_rider_presence(rider_id),
  status text not null check (status in ('active','accepted','rejected','released','completed')),
  assigned_by uuid not null references auth.users(id),
  assigned_at timestamptz not null default now(),
  responded_at timestamptz,
  ended_at timestamptz
);
create unique index if not exists delivery_one_live_assignment_per_order
  on public.delivery_order_assignments(order_id)
  where status in ('active','accepted');

create table if not exists public.delivery_dispatch_commands (
  command_id uuid primary key,
  command_type text not null check (command_type in ('assign','reject')),
  order_id text not null,
  actor_user_id uuid not null references auth.users(id),
  result jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.delivery_dispatch_audit (
  id bigint generated always as identity primary key,
  command_id uuid not null unique references public.delivery_dispatch_commands(command_id),
  order_id text not null,
  actor_user_id uuid not null references auth.users(id),
  actor_role text not null check (actor_role in ('operator','admin','rider')),
  action text not null check (action in ('assigned','rejected','released_to_queue')),
  previous_rider_id text,
  new_rider_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.delivery_orders enable row level security;
alter table public.delivery_rider_presence enable row level security;
alter table public.delivery_order_assignments enable row level security;
alter table public.delivery_dispatch_commands enable row level security;
alter table public.delivery_dispatch_audit enable row level security;

revoke all on public.delivery_orders, public.delivery_rider_presence,
  public.delivery_order_assignments, public.delivery_dispatch_commands,
  public.delivery_dispatch_audit from public, anon, authenticated;
grant select, insert, update, delete on public.delivery_orders,
  public.delivery_rider_presence, public.delivery_order_assignments,
  public.delivery_dispatch_commands, public.delivery_dispatch_audit to service_role;

create or replace function public.delivery_assign_order(
  p_order_id text, p_rider_id text, p_command_id uuid, p_actor_user_id uuid
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_uid uuid := p_actor_user_id;
  v_role text;
  v_order public.delivery_orders%rowtype;
  v_presence public.delivery_rider_presence%rowtype;
  v_active_count integer;
  v_result jsonb;
begin
  if v_uid is null then raise exception using errcode = '28000', message = 'ACTOR_REQUIRED'; end if;
  select m.role into v_role from public.delivery_memberships m
    where m.user_id = v_uid and m.active = true;
  if v_role is null or v_role not in ('operator','admin') then
    raise exception using errcode = '42501', message = 'DISPATCH_PERMISSION_REQUIRED';
  end if;
  select c.result into v_result from public.delivery_dispatch_commands c
    where c.command_id = p_command_id and c.actor_user_id = v_uid;
  if found then return v_result; end if;

  select * into v_order from public.delivery_orders where order_id = p_order_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'ORDER_NOT_FOUND'; end if;
  -- Recheck after the row lock so concurrent retries of the same command
  -- return the committed result instead of failing on the updated order state.
  select c.result into v_result from public.delivery_dispatch_commands c
    where c.command_id = p_command_id and c.actor_user_id = v_uid;
  if found then return v_result; end if;
  if v_order.status <> 'ready' or v_order.assigned_rider_id is not null then
    raise exception using errcode = '55000', message = 'ORDER_NOT_ASSIGNABLE';
  end if;
  select * into v_presence from public.delivery_rider_presence where rider_id = p_rider_id for update;
  if not found or not v_presence.active or v_presence.availability = 'offline' then
    raise exception using errcode = '55000', message = 'RIDER_NOT_AVAILABLE';
  end if;
  if not exists (select 1 from public.delivery_memberships m
      where m.rider_id = p_rider_id and m.role = 'rider' and m.active = true) then
    raise exception using errcode = '42501', message = 'RIDER_IDENTITY_INACTIVE';
  end if;
  select count(*) into v_active_count from public.delivery_order_assignments a
    where a.rider_id = p_rider_id and a.status in ('active','accepted');
  if v_active_count >= 2 then
    raise exception using errcode = '55000', message = 'RIDER_ACTIVE_ORDER_LIMIT';
  end if;

  insert into public.delivery_order_assignments(order_id,rider_id,status,assigned_by)
    values (p_order_id,p_rider_id,'active',v_uid);
  update public.delivery_orders set status = 'assigned', assigned_rider_id = p_rider_id,
    version = version + 1, updated_at = now() where order_id = p_order_id;
  v_result := jsonb_build_object('ok',true,'commandId',p_command_id,
    'orderId',p_order_id,'riderId',p_rider_id,'status','assigned');
  insert into public.delivery_dispatch_commands(command_id,command_type,order_id,actor_user_id,result)
    values (p_command_id,'assign',p_order_id,v_uid,v_result);
  insert into public.delivery_dispatch_audit(command_id,order_id,actor_user_id,actor_role,action,new_rider_id)
    values (p_command_id,p_order_id,v_uid,v_role,'assigned',p_rider_id);
  return v_result;
end;
$$;

create or replace function public.delivery_reject_assignment(
  p_order_id text, p_command_id uuid, p_reason text, p_actor_user_id uuid
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_uid uuid := p_actor_user_id;
  v_role text;
  v_rider_id text;
  v_order public.delivery_orders%rowtype;
  v_result jsonb;
begin
  if v_uid is null then raise exception using errcode = '28000', message = 'ACTOR_REQUIRED'; end if;
  select m.role, m.rider_id into v_role, v_rider_id from public.delivery_memberships m
    where m.user_id = v_uid and m.active = true;
  if v_role is distinct from 'rider' or v_rider_id is null then
    raise exception using errcode = '42501', message = 'RIDER_PERMISSION_REQUIRED';
  end if;
  select c.result into v_result from public.delivery_dispatch_commands c
    where c.command_id = p_command_id and c.actor_user_id = v_uid;
  if found then return v_result; end if;

  select * into v_order from public.delivery_orders where order_id = p_order_id for update;
  if not found then raise exception using errcode = 'P0002', message = 'ORDER_NOT_FOUND'; end if;
  -- Recheck after locking the order to make concurrent retries idempotent.
  select c.result into v_result from public.delivery_dispatch_commands c
    where c.command_id = p_command_id and c.actor_user_id = v_uid;
  if found then return v_result; end if;
  if v_order.assigned_rider_id is distinct from v_rider_id or v_order.status <> 'assigned' then
    raise exception using errcode = '42501', message = 'ASSIGNMENT_NOT_OWNED';
  end if;
  update public.delivery_order_assignments set status = 'rejected', responded_at = now(), ended_at = now()
    where order_id = p_order_id and rider_id = v_rider_id and status in ('active','accepted');
  if not found then raise exception using errcode = '55000', message = 'ACTIVE_ASSIGNMENT_NOT_FOUND'; end if;

  -- The customer order returns to the ready queue; it is NOT cancelled.
  -- A separate dispatch worker/operator chooses the next eligible rider.
  update public.delivery_orders set status = 'ready', assigned_rider_id = null,
    version = version + 1, updated_at = now() where order_id = p_order_id;
  v_result := jsonb_build_object('ok',true,'commandId',p_command_id,
    'orderId',p_order_id,'previousRiderId',v_rider_id,'status','ready',
    'nextAction','operator_or_dispatcher_reassignment');
  insert into public.delivery_dispatch_commands(command_id,command_type,order_id,actor_user_id,result)
    values (p_command_id,'reject',p_order_id,v_uid,v_result);
  insert into public.delivery_dispatch_audit(command_id,order_id,actor_user_id,actor_role,action,previous_rider_id,details)
    values (p_command_id,p_order_id,v_uid,'rider','released_to_queue',v_rider_id,
      jsonb_build_object('reason',left(coalesce(p_reason,''),500)));
  return v_result;
end;
$$;

revoke all on function public.delivery_assign_order(text,text,uuid,uuid) from public, anon, authenticated;
revoke all on function public.delivery_reject_assignment(text,uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.delivery_assign_order(text,text,uuid,uuid) to service_role;
grant execute on function public.delivery_reject_assignment(text,uuid,text,uuid) to service_role;

comment on function public.delivery_assign_order(text,text,uuid,uuid) is
  'SECURITY INVOKER service-role RPC only. Caller identity is verified by the Edge Function; locks order and rider, enforces max two active assignments and command idempotency.';
comment on function public.delivery_reject_assignment(text,uuid,text,uuid) is
  'SECURITY INVOKER service-role RPC only. Caller identity is verified by the Edge Function; releases assignment and returns customer order to ready queue, never cancels customer order.';
