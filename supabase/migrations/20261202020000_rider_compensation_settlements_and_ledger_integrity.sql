-- Financial integrity and rider compensation settlement lifecycle.
-- Keeps accruals immutable as earned amounts; actual payments are recorded separately.

create unique index if not exists rider_compensation_accruals_org_id_rider_id_uq
  on public.rider_compensation_accruals (organization_id, id, rider_id);

create table if not exists public.rider_compensation_settlements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete restrict,
  rider_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null default 'MXN' check (currency = 'MXN'),
  payment_method text not null check (payment_method in ('bank_transfer','cash','other')),
  payment_reference text not null check (length(btrim(payment_reference)) between 3 and 160),
  status text not null default 'paid' check (status in ('paid','reversed')),
  paid_at timestamptz not null default now(),
  recorded_by uuid not null,
  notes text,
  created_at timestamptz not null default now(),
  constraint rider_compensation_settlements_rider_org_fk
    foreign key (organization_id, rider_id)
    references public.riders(organization_id, id) on delete restrict,
  constraint rider_compensation_settlements_org_id_rider_uq
    unique (organization_id, id, rider_id)
);

create table if not exists public.rider_compensation_settlement_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  settlement_id uuid not null,
  rider_id uuid not null,
  accrual_id uuid not null,
  amount_cents bigint not null check (amount_cents > 0),
  created_at timestamptz not null default now(),
  constraint rider_comp_settlement_items_settlement_fk
    foreign key (organization_id, settlement_id, rider_id)
    references public.rider_compensation_settlements(organization_id, id, rider_id)
    on delete restrict,
  constraint rider_comp_settlement_items_accrual_fk
    foreign key (organization_id, accrual_id, rider_id)
    references public.rider_compensation_accruals(organization_id, id, rider_id)
    on delete restrict,
  constraint rider_comp_settlement_items_accrual_uq unique (organization_id, accrual_id)
);

create index if not exists rider_compensation_settlements_rider_paid_idx
  on public.rider_compensation_settlements(organization_id, rider_id, paid_at desc);
create index if not exists rider_compensation_settlement_items_settlement_idx
  on public.rider_compensation_settlement_items(organization_id, settlement_id);

alter table public.rider_compensation_settlements enable row level security;
alter table public.rider_compensation_settlement_items enable row level security;
revoke all on public.rider_compensation_settlements from anon, authenticated;
revoke all on public.rider_compensation_settlement_items from anon, authenticated;
grant select, insert, update, delete on public.rider_compensation_settlements to service_role;
grant select, insert, update, delete on public.rider_compensation_settlement_items to service_role;

create or replace function public.admin_review_rider_compensation(
  p_accrual_id uuid,
  p_decision text,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_accrual public.rider_compensation_accruals%rowtype;
  v_uid uuid := auth.uid();
begin
  if v_uid is null or not app_private.is_staff(array['platform_owner','platform_admin']) then
    raise exception 'not_allowed' using errcode='42501';
  end if;
  if p_decision not in ('approve','void') then
    raise exception 'invalid_decision' using errcode='22023';
  end if;

  select * into v_accrual
  from public.rider_compensation_accruals
  where id=p_accrual_id
  for update;

  if not found then
    raise exception 'accrual_not_found' using errcode='P0002';
  end if;
  if v_accrual.status <> 'pending_review' then
    raise exception 'accrual_not_pending_review' using errcode='23514';
  end if;

  update public.rider_compensation_accruals
  set status=case when p_decision='approve' then 'approved' else 'void' end,
      reviewed_by=v_uid,
      reviewed_at=now(),
      review_notes=nullif(btrim(coalesce(p_notes,'')),'')
  where id=v_accrual.id
  returning * into v_accrual;

  insert into public.audit_log (organization_id,actor_user_id,action,entity_type,entity_id,details)
  values (v_accrual.organization_id,v_uid,'rider.compensation.reviewed',
    'rider_compensation_accrual',v_accrual.id::text,
    jsonb_build_object('decision',p_decision,'amount_cents',v_accrual.total_pay_cents));

  return jsonb_build_object('ok',true,'accrual_id',v_accrual.id,
    'status',v_accrual.status,'amount_cents',v_accrual.total_pay_cents);
end;
$function$;

create or replace function public.admin_record_rider_compensation_settlement(
  p_rider_id uuid,
  p_accrual_ids uuid[],
  p_payment_method text,
  p_payment_reference text,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid := app_private.operator_org_id();
  v_settlement public.rider_compensation_settlements%rowtype;
  v_total bigint;
  v_count integer;
  v_inserted integer;
begin
  if v_uid is null or not app_private.is_staff(array['platform_owner','platform_admin']) then
    raise exception 'not_allowed' using errcode='42501';
  end if;
  if p_rider_id is null or coalesce(array_length(p_accrual_ids,1),0)=0 then
    raise exception 'rider_and_accruals_required' using errcode='22023';
  end if;
  if p_payment_method not in ('bank_transfer','cash','other') then
    raise exception 'invalid_payment_method' using errcode='22023';
  end if;
  if p_payment_reference is null or length(btrim(p_payment_reference)) not between 3 and 160 then
    raise exception 'payment_reference_required' using errcode='22023';
  end if;
  if (select count(distinct x) from unnest(p_accrual_ids) x) <> cardinality(p_accrual_ids) then
    raise exception 'duplicate_accrual_ids' using errcode='22023';
  end if;

  perform 1 from public.riders
  where id=p_rider_id and organization_id=v_org
  for update;
  if not found then
    raise exception 'rider_not_in_platform_organization' using errcode='42501';
  end if;

  select count(*),coalesce(sum(total_pay_cents),0)
    into v_count,v_total
  from public.rider_compensation_accruals
  where organization_id=v_org
    and rider_id=p_rider_id
    and id=any(p_accrual_ids)
    and status='approved'
  for update;

  if v_count <> cardinality(p_accrual_ids) then
    raise exception 'all_accruals_must_be_approved_and_belong_to_rider' using errcode='23514';
  end if;
  if v_total <= 0 then
    raise exception 'settlement_amount_must_be_positive' using errcode='23514';
  end if;

  insert into public.rider_compensation_settlements(
    organization_id,rider_id,amount_cents,payment_method,payment_reference,
    recorded_by,notes
  ) values (
    v_org,p_rider_id,v_total,p_payment_method,btrim(p_payment_reference),
    v_uid,nullif(btrim(coalesce(p_notes,'')),'')
  ) returning * into v_settlement;

  insert into public.rider_compensation_settlement_items(
    organization_id,settlement_id,rider_id,accrual_id,amount_cents
  )
  select v_org,v_settlement.id,p_rider_id,a.id,a.total_pay_cents
  from public.rider_compensation_accruals a
  where a.organization_id=v_org and a.rider_id=p_rider_id
    and a.id=any(p_accrual_ids) and a.status='approved';

  get diagnostics v_inserted = row_count;
  if v_inserted <> cardinality(p_accrual_ids) then
    raise exception 'settlement_item_count_mismatch' using errcode='40001';
  end if;

  insert into public.audit_log (organization_id,actor_user_id,action,entity_type,entity_id,details)
  values (v_org,v_uid,'rider.compensation.settled','rider_compensation_settlement',
    v_settlement.id::text,
    jsonb_build_object('rider_id',p_rider_id,'amount_cents',v_total,
      'accrual_ids',to_jsonb(p_accrual_ids),'payment_method',p_payment_method,
      'payment_reference',btrim(p_payment_reference)));

  return jsonb_build_object('ok',true,'settlement_id',v_settlement.id,
    'rider_id',p_rider_id,'amount_cents',v_total,'currency','MXN',
    'paid_at',v_settlement.paid_at,'payment_reference',v_settlement.payment_reference,
    'accrual_count',v_inserted);
end;
$function$;

create or replace function public.my_rider_compensation_finance()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_rider_id uuid;
  v_org uuid;
  v_result jsonb;
begin
  if v_uid is null then
    raise exception 'authentication_required' using errcode='42501';
  end if;

  select r.id,r.organization_id into v_rider_id,v_org
  from public.riders r
  where r.user_id=v_uid and r.onboarding_status='approved'
  order by r.created_at desc
  limit 1;

  if v_rider_id is null then
    raise exception 'rider_profile_not_found' using errcode='P0002';
  end if;

  select jsonb_build_object(
    'rider_id',v_rider_id,
    'pending_review_cents',coalesce(sum(a.total_pay_cents) filter(where a.status='pending_review'),0),
    'approved_unpaid_cents',coalesce(sum(a.total_pay_cents) filter(where a.status='approved' and si.accrual_id is null),0),
    'paid_cents',coalesce(sum(a.total_pay_cents) filter(where si.accrual_id is not null),0),
    'currency','MXN'
  ) into v_result
  from public.rider_compensation_accruals a
  left join public.rider_compensation_settlement_items si
    on si.organization_id=a.organization_id and si.accrual_id=a.id
  where a.organization_id=v_org and a.rider_id=v_rider_id;

  return coalesce(v_result,'{}'::jsonb);
end;
$function$;

-- Enforce that every ledger entry uses an active account in the transaction's organization.
create or replace function app_private.ledger_entry_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  t public.ledger_transactions;
  a public.ledger_accounts;
begin
  select * into t from public.ledger_transactions where id=new.transaction_id;
  if t.txid is distinct from txid_current() then
    raise exception 'No se pueden agregar asientos a una transacción contable ya cerrada' using errcode='42501';
  end if;
  select * into a from public.ledger_accounts where id=new.account_id;
  if a.id is null or a.status <> 'active' or a.currency <> new.currency
     or t.currency <> new.currency or a.organization_id <> t.organization_id then
    raise exception 'Cuenta inactiva, moneda inconsistente u organización contable incorrecta' using errcode='23514';
  end if;
  return new;
end;
$function$;

-- Keep the platform ledger posting API constrained to the platform chart of accounts.
create or replace function app_private.post_ledger_transaction(
  p_txn_type text,
  p_idempotency_key text,
  p_entries jsonb,
  p_order_id uuid default null,
  p_tariff_version_id uuid default null,
  p_description text default null,
  p_external_ref text default null,
  p_reverses uuid default null,
  p_currency text default 'MXN'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  t uuid;
  e jsonb;
  ex uuid;
  op uuid := app_private.operator_org_id();
begin
  if op is null then
    raise exception 'platform_organization_not_found' using errcode='23503';
  end if;
  select id into ex from public.ledger_transactions
  where organization_id=op and idempotency_key=p_idempotency_key;
  if ex is not null then return ex; end if;
  if p_entries is null or jsonb_typeof(p_entries)<>'array' or jsonb_array_length(p_entries)<2 then
    raise exception 'Se requieren al menos dos asientos' using errcode='23514';
  end if;
  if (p_txn_type='reversal') is distinct from (p_reverses is not null) then
    raise exception 'txn_type reversal y reverses_transaction_id deben coincidir' using errcode='23514';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_entries) x
    left join public.ledger_accounts a on a.id=(x->>'account_id')::uuid
    where a.id is null or a.organization_id<>op or a.status<>'active'
      or a.currency<>p_currency
  ) then
    raise exception 'Cada cuenta debe estar activa y pertenecer al libro mayor de la plataforma' using errcode='23514';
  end if;

  insert into public.ledger_transactions(
    txn_type,order_id,tariff_version_id,idempotency_key,reverses_transaction_id,
    currency,description,external_ref,created_by
  ) values (
    p_txn_type,p_order_id,p_tariff_version_id,p_idempotency_key,p_reverses,
    p_currency,p_description,p_external_ref,auth.uid()
  ) returning id into t;

  for e in select * from jsonb_array_elements(p_entries) loop
    insert into public.ledger_entries(transaction_id,account_id,direction,amount_cents,currency)
    values(t,(e->>'account_id')::uuid,e->>'direction',(e->>'amount_cents')::bigint,p_currency);
  end loop;

  if p_reverses is not null then
    if exists (
      select account_id,direction,amount_cents from public.ledger_entries where transaction_id=p_reverses
      except all
      select account_id,case direction when 'debit' then 'credit' else 'debit' end,amount_cents
      from public.ledger_entries where transaction_id=t
    ) or exists (
      select account_id,case direction when 'debit' then 'credit' else 'debit' end,amount_cents
      from public.ledger_entries where transaction_id=t
      except all
      select account_id,direction,amount_cents from public.ledger_entries where transaction_id=p_reverses
    ) then
      raise exception 'La reversa debe reflejar exactamente el asiento original' using errcode='23514';
    end if;
  end if;

  set constraints all immediate;
  set constraints all deferred;

  insert into public.audit_log(organization_id,actor_user_id,action,entity_type,entity_id,details)
  values(op,auth.uid(),'ledger.posted','ledger_transaction',t::text,
    jsonb_build_object('txn_type',p_txn_type,'order_id',p_order_id,'idempotency_key',p_idempotency_key));
  return t;
end;
$function$;

revoke all on function public.admin_review_rider_compensation(uuid,text,text) from public,anon;
revoke all on function public.admin_record_rider_compensation_settlement(uuid,uuid[],text,text,text) from public,anon;
revoke all on function public.my_rider_compensation_finance() from public,anon;
grant execute on function public.admin_review_rider_compensation(uuid,text,text) to authenticated;
grant execute on function public.admin_record_rider_compensation_settlement(uuid,uuid[],text,text,text) to authenticated;
grant execute on function public.my_rider_compensation_finance() to authenticated;

revoke all on function app_private.post_ledger_transaction(text,text,jsonb,uuid,uuid,text,text,uuid,text) from public,anon,authenticated;
grant execute on function app_private.post_ledger_transaction(text,text,jsonb,uuid,uuid,text,text,uuid,text) to service_role;
