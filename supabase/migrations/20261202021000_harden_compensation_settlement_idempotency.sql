-- Correct settlement locking/idempotency and make rider finance organization-profile specific.

create unique index if not exists rider_compensation_settlements_org_reference_uq
  on public.rider_compensation_settlements(organization_id,payment_reference);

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
  v_existing_ids uuid[];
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

  -- Repeated submission with the same provider/reference and same accrual set is safe.
  select s.* into v_settlement
  from public.rider_compensation_settlements s
  where s.organization_id=v_org and s.payment_reference=btrim(p_payment_reference);
  if found then
    select array_agg(i.accrual_id order by i.accrual_id) into v_existing_ids
    from public.rider_compensation_settlement_items i
    where i.organization_id=v_org and i.settlement_id=v_settlement.id;
    if v_settlement.rider_id=p_rider_id
       and v_existing_ids=(select array_agg(x order by x) from unnest(p_accrual_ids) x)
       and v_settlement.payment_method=p_payment_method then
      return jsonb_build_object('ok',true,'already_recorded',true,
        'settlement_id',v_settlement.id,'rider_id',p_rider_id,
        'amount_cents',v_settlement.amount_cents,'currency',v_settlement.currency,
        'paid_at',v_settlement.paid_at,'payment_reference',v_settlement.payment_reference,
        'accrual_count',cardinality(p_accrual_ids));
    end if;
    raise exception 'payment_reference_already_used_for_different_settlement' using errcode='23505';
  end if;

  perform 1 from public.riders
  where id=p_rider_id and organization_id=v_org
  for update;
  if not found then
    raise exception 'rider_not_in_platform_organization' using errcode='42501';
  end if;

  -- Lock the exact approved accrual rows before calculating the payout.
  perform 1 from public.rider_compensation_accruals
  where organization_id=v_org and rider_id=p_rider_id
    and id=any(p_accrual_ids) and status='approved'
  for update;

  select count(*),coalesce(sum(total_pay_cents),0)
    into v_count,v_total
  from public.rider_compensation_accruals
  where organization_id=v_org and rider_id=p_rider_id
    and id=any(p_accrual_ids) and status='approved';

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

  insert into public.audit_log(organization_id,actor_user_id,action,entity_type,entity_id,details)
  values(v_org,v_uid,'rider.compensation.settled','rider_compensation_settlement',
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

drop function if exists public.my_rider_compensation_finance();
create or replace function public.my_rider_compensation_finance(p_rider_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_result jsonb;
begin
  if v_uid is null then
    raise exception 'authentication_required' using errcode='42501';
  end if;

  select r.organization_id into v_org
  from public.riders r
  where r.id=p_rider_id and r.user_id=v_uid and r.onboarding_status='approved';

  if v_org is null then
    raise exception 'rider_profile_not_found_or_not_owned' using errcode='42501';
  end if;

  select jsonb_build_object(
    'rider_id',p_rider_id,
    'pending_review_cents',coalesce(sum(a.total_pay_cents) filter(where a.status='pending_review'),0),
    'approved_unpaid_cents',coalesce(sum(a.total_pay_cents) filter(where a.status='approved' and si.accrual_id is null),0),
    'paid_cents',coalesce(sum(a.total_pay_cents) filter(where si.accrual_id is not null),0),
    'currency','MXN'
  ) into v_result
  from public.rider_compensation_accruals a
  left join public.rider_compensation_settlement_items si
    on si.organization_id=a.organization_id and si.accrual_id=a.id
  where a.organization_id=v_org and a.rider_id=p_rider_id;

  return coalesce(v_result,'{}'::jsonb);
end;
$function$;

revoke all on function public.my_rider_compensation_finance(uuid) from public,anon;
grant execute on function public.my_rider_compensation_finance(uuid) to authenticated;
