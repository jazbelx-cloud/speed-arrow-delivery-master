-- SPEED ARROW: immutable referral audit trail and payment-reference deduplication.
-- Applied to production Supabase on 2026-11-30.

create table if not exists public.rider_referral_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  referral_id uuid not null references public.rider_referrals(id) on delete restrict,
  actor_user_id uuid null,
  event_type text not null check (event_type in ('referral_created','progress_updated','qualified','approved','rejected','paid','status_changed')),
  previous_status text null,
  new_status text null,
  notes text null,
  payment_reference text null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists rider_referral_events_referral_created_idx on public.rider_referral_events(referral_id, created_at desc);
create index if not exists rider_referral_events_org_created_idx on public.rider_referral_events(organization_id, created_at desc);
alter table public.rider_referral_events enable row level security;
revoke all on public.rider_referral_events from public, anon, authenticated;
grant select, insert on public.rider_referral_events to service_role;

create unique index if not exists rider_referrals_unique_payment_reference
  on public.rider_referrals(organization_id, lower(btrim(payment_reference)))
  where payment_reference is not null;
alter table public.rider_referrals drop constraint if exists rider_referrals_payment_reference_not_blank;
alter table public.rider_referrals add constraint rider_referrals_payment_reference_not_blank
  check (payment_reference is null or length(btrim(payment_reference)) > 0);

create or replace function app_private.audit_rider_referral_change()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare v_event text; v_previous_status text; v_new_status text; v_metadata jsonb := '{}'::jsonb;
        v_notes text; v_payment_reference text;
begin
  if tg_op = 'INSERT' then
    insert into public.rider_referral_events
      (organization_id, referral_id, actor_user_id, event_type, new_status, metadata)
    values (new.organization_id, new.id, auth.uid(), 'referral_created', new.status,
      jsonb_build_object('referrer_rider_id',new.referrer_rider_id,'referred_rider_id',new.referred_rider_id,
        'qualification_target',new.qualification_target,'reward_cents',new.reward_cents));
    return new;
  end if;
  if new.status is distinct from old.status then
    v_previous_status := old.status; v_new_status := new.status;
    v_event := case new.status when 'qualified' then 'qualified' when 'approved' then 'approved'
      when 'rejected' then 'rejected' when 'paid' then 'paid' else 'status_changed' end;
    v_notes := new.review_notes; v_payment_reference := new.payment_reference;
  elsif new.completed_deliveries is distinct from old.completed_deliveries then
    v_event := 'progress_updated'; v_previous_status := old.status; v_new_status := new.status;
    v_metadata := jsonb_build_object('previous_completed_deliveries',old.completed_deliveries,
      'completed_deliveries',new.completed_deliveries,'qualification_target',new.qualification_target);
  else return new;
  end if;
  insert into public.rider_referral_events
    (organization_id,referral_id,actor_user_id,event_type,previous_status,new_status,notes,payment_reference,metadata)
  values (new.organization_id,new.id,auth.uid(),v_event,v_previous_status,v_new_status,v_notes,v_payment_reference,v_metadata);
  return new;
end;
$$;
drop trigger if exists rider_referrals_audit_changes on public.rider_referrals;
create trigger rider_referrals_audit_changes after insert or update of status, completed_deliveries
  on public.rider_referrals for each row execute function app_private.audit_rider_referral_change();

create or replace function app_private.mark_rider_referral_paid(p_referral_id uuid,p_payment_reference text default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v public.rider_referrals%rowtype;
begin
  if current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
    and ((select auth.uid()) is null or not app_private.is_staff(array['platform_owner','platform_admin'])) then
    raise exception 'not_allowed' using errcode='42501';
  end if;
  if p_payment_reference is null or length(btrim(p_payment_reference)) = 0 then raise exception 'payment_reference_required'; end if;
  select * into v from public.rider_referrals where id=p_referral_id for update;
  if not found then raise exception 'referral_not_found'; end if;
  if v.status <> 'approved' then raise exception 'referral_not_approved'; end if;
  update public.rider_referrals set status='paid',paid_at=now(),payment_reference=btrim(p_payment_reference),updated_at=now()
    where id=p_referral_id returning * into v;
  return jsonb_build_object('ok',true,'referral_id',v.id,'status',v.status,'paid_mxn',v.reward_cents/100.0);
end;
$$;
revoke all on function app_private.audit_rider_referral_change() from public, anon, authenticated;
revoke all on function app_private.mark_rider_referral_paid(uuid,text) from public, anon, authenticated;
grant execute on function app_private.mark_rider_referral_paid(uuid,text) to service_role;

create or replace function public.admin_list_rider_referral_events(p_referral_id uuid default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not app_private.is_staff(array['platform_owner','platform_admin']) then
    raise exception 'not_allowed' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'referral_id',e.referral_id,'event_type',e.event_type,
    'previous_status',e.previous_status,'new_status',e.new_status,'actor_user_id',e.actor_user_id,
    'notes',e.notes,'payment_reference',e.payment_reference,'metadata',e.metadata,'created_at',e.created_at)
    order by e.created_at desc),'[]'::jsonb) into v_result
  from public.rider_referral_events e
  where (p_referral_id is null or e.referral_id=p_referral_id)
    and e.organization_id in (
      select r.organization_id from public.riders r where r.user_id=auth.uid()
      union select s.organization_id from public.staff_members s where s.user_id=auth.uid()
    );
  return v_result;
end;
$$;
revoke all on function public.admin_list_rider_referral_events(uuid) from public, anon;
grant execute on function public.admin_list_rider_referral_events(uuid) to authenticated;
