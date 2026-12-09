-- SPEED ARROW financial policy v2
-- Rider receives 90% of the distance tariff; platform retains 10%.
-- Market bonus is additional and belongs 100% to the rider.
-- Settlements are not implicitly marked paid by table defaults.

begin;

alter table public.rider_compensation_accruals
  add column if not exists platform_share_cents bigint not null default 0
  check (platform_share_cents >= 0);

create or replace function app_private.compute_rider_compensation(
  p_version_id uuid,
  p_distance_km numeric,
  p_vertical text default 'delivery'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_version public.rider_compensation_versions%rowtype;
  v_rounded_km integer;
  v_base_tariff bigint;
  v_rider_base bigint;
  v_platform_share bigint;
  v_market_bonus bigint := 0;
begin
  if p_distance_km is null or p_distance_km < 0 then
    raise exception 'invalid_distance' using errcode = '22023';
  end if;

  select * into v_version
  from public.rider_compensation_versions
  where id = p_version_id;

  if not found then
    raise exception 'compensation_version_not_found' using errcode = 'P0002';
  end if;

  v_rounded_km := ceil(p_distance_km)::integer;

  if p_distance_km > v_version.max_distance_km then
    return jsonb_build_object(
      'eligible', false,
      'reason', 'distance_exceeds_maximum',
      'distance_km', p_distance_km,
      'rounded_distance_km', v_rounded_km,
      'max_distance_km', v_version.max_distance_km,
      'base_tariff_cents', 0,
      'base_pay_cents', 0,
      'platform_share_cents', 0,
      'market_bonus_cents', 0,
      'total_rider_pay_cents', 0,
      'currency', 'MXN',
      'version_id', p_version_id
    );
  end if;

  select rr.amount_cents into v_base_tariff
  from public.rider_compensation_rules rr
  where rr.version_id = p_version_id
    and rr.rule_type = 'distance_base'
    and p_distance_km <= rr.max_distance_km
    and (
      p_distance_km > rr.min_distance_km
      or (p_distance_km = rr.min_distance_km
          and not coalesce((rr.condition->>'min_exclusive')::boolean, false))
    )
  order by rr.max_distance_km asc, rr.sort_order
  limit 1;

  if v_base_tariff is null then
    raise exception 'no_distance_compensation_rule_for_distance_%', p_distance_km
      using errcode = 'P0002';
  end if;

  v_rider_base := round(v_base_tariff::numeric * 0.90)::bigint;
  v_platform_share := v_base_tariff - v_rider_base;

  if lower(coalesce(p_vertical, '')) = 'market' then
    select rr.amount_cents into v_market_bonus
    from public.rider_compensation_rules rr
    where rr.version_id = p_version_id
      and rr.rule_type = 'market_bonus'
      and (rr.applies_to_vertical is null
           or lower(rr.applies_to_vertical) = 'market')
    order by rr.sort_order
    limit 1;
    v_market_bonus := coalesce(v_market_bonus, 0);
  end if;

  return jsonb_build_object(
    'eligible', true,
    'distance_km', p_distance_km,
    'rounded_distance_km', v_rounded_km,
    'base_tariff_cents', v_base_tariff,
    'base_pay_cents', v_rider_base,
    'platform_share_cents', v_platform_share,
    'market_bonus_cents', v_market_bonus,
    'total_rider_pay_cents', v_rider_base + v_market_bonus,
    'currency', 'MXN',
    'version_id', p_version_id,
    'bonus_referral_excluded', true,
    'policy', 'rider_90_platform_10_market_bonus_100_percent_rider'
  );
end;
$function$;

create or replace function app_private.try_record_rider_compensation_from_route(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order public.delivery_orders%rowtype;
  v_metric public.delivery_order_route_metrics%rowtype;
  v_version public.rider_compensation_versions%rowtype;
  v_calc jsonb;
  v_vertical text;
  v_distance_km numeric;
begin
  if p_order_id is null then
    return jsonb_build_object('ok', false, 'reason', 'missing_order_id');
  end if;

  select * into v_order
  from public.delivery_orders
  where id = p_order_id;

  if not found or v_order.status <> 'delivered' or v_order.assigned_rider_id is null then
    return jsonb_build_object('ok', false, 'reason', 'order_not_completed_or_unassigned');
  end if;

  select * into v_metric
  from public.delivery_order_route_metrics
  where organization_id = v_order.organization_id
    and order_id = v_order.id;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'route_metric_missing');
  end if;

  v_vertical := lower(coalesce(v_order.source_order_snapshot->>'source_vertical', ''));
  if v_vertical not in ('delivery', 'market') then
    if v_order.delivery_mode = 'individual' and v_order.service_type = 'standard' then
      v_vertical := 'delivery';
    else
      v_vertical := lower(coalesce(v_metric.source_vertical, 'delivery'));
    end if;
  end if;

  if v_vertical not in ('delivery', 'market')
     or v_metric.distance_meters is null
     or v_metric.distance_meters <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_route_metric');
  end if;

  if exists (
    select 1 from public.rider_compensation_accruals
    where organization_id = v_order.organization_id
      and order_id = v_order.id
  ) then
    return jsonb_build_object('ok', true, 'already_recorded', true);
  end if;

  select v.* into v_version
  from public.rider_compensation_versions v
  join public.rider_compensation_plans p on p.id = v.plan_id
  where p.organization_id = v_order.organization_id
    and p.status = 'active'
    and v.status = 'published'
    and (v.effective_from is null or v.effective_from <= now())
    and (v.effective_to is null or v.effective_to > now())
  order by v.effective_from desc nulls last, v.version_number desc
  limit 1;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_active_published_compensation_policy');
  end if;

  v_distance_km := v_metric.distance_meters::numeric / 1000;
  v_calc := app_private.compute_rider_compensation(v_version.id, v_distance_km, v_vertical);

  if coalesce((v_calc->>'eligible')::boolean, false) is not true then
    return jsonb_build_object('ok', false, 'reason', coalesce(v_calc->>'reason', 'ineligible_distance'));
  end if;

  insert into public.rider_compensation_accruals(
    organization_id, order_id, rider_id, compensation_version_id, vertical,
    distance_km, route_provider, route_reference, route_evidence,
    base_pay_cents, platform_share_cents, market_bonus_cents,
    total_pay_cents, currency, calculation
  )
  values (
    v_order.organization_id, v_order.id, v_order.assigned_rider_id, v_version.id, v_vertical,
    v_distance_km, v_metric.provider, v_metric.id::text,
    jsonb_build_object(
      'route_metric_id', v_metric.id,
      'source_system', v_metric.source_system,
      'source_vertical', v_vertical,
      'metric_source_vertical', v_metric.source_vertical,
      'profile', v_metric.profile,
      'distance_meters', v_metric.distance_meters,
      'duration_seconds', v_metric.duration_seconds,
      'origin', v_metric.origin,
      'destination', v_metric.destination,
      'route_evidence', v_metric.route_evidence,
      'calculated_at', v_metric.calculated_at
    ),
    (v_calc->>'base_pay_cents')::bigint,
    (v_calc->>'platform_share_cents')::bigint,
    (v_calc->>'market_bonus_cents')::bigint,
    (v_calc->>'total_rider_pay_cents')::bigint,
    'MXN',
    v_calc
  )
  on conflict (organization_id, order_id) do nothing;

  return jsonb_build_object(
    'ok', true,
    'recorded', true,
    'vertical', v_vertical,
    'distance_km', v_distance_km,
    'base_tariff_cents', (v_calc->>'base_tariff_cents')::bigint,
    'rider_base_pay_cents', (v_calc->>'base_pay_cents')::bigint,
    'platform_share_cents', (v_calc->>'platform_share_cents')::bigint,
    'market_bonus_cents', (v_calc->>'market_bonus_cents')::bigint,
    'total_rider_pay_cents', (v_calc->>'total_rider_pay_cents')::bigint
  );
end;
$function$;

-- A settlement row must not become paid merely because it was inserted.
alter table public.rider_compensation_settlements
  alter column status set default 'pending_confirmation',
  alter column paid_at drop not null,
  alter column paid_at drop default;

alter table public.rider_compensation_settlements
  drop constraint if exists rider_compensation_settlements_status_check;

alter table public.rider_compensation_settlements
  add constraint rider_compensation_settlements_status_check
  check (status in ('pending_confirmation', 'paid', 'reversed'));

-- Preserve the existing admin workflow: this RPC is called only after the operator
-- has the actual transfer/cash reference and explicitly records the payment.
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
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_rider_id is null or coalesce(array_length(p_accrual_ids, 1), 0) = 0 then
    raise exception 'rider_and_accruals_required' using errcode = '22023';
  end if;
  if p_payment_method not in ('bank_transfer', 'cash', 'other') then
    raise exception 'invalid_payment_method' using errcode = '22023';
  end if;
  if p_payment_reference is null or length(btrim(p_payment_reference)) not between 3 and 160 then
    raise exception 'payment_reference_required' using errcode = '22023';
  end if;
  if (select count(distinct x) from unnest(p_accrual_ids) x) <> cardinality(p_accrual_ids) then
    raise exception 'duplicate_accrual_ids' using errcode = '22023';
  end if;

  select s.* into v_settlement
  from public.rider_compensation_settlements s
  where s.organization_id = v_org
    and s.payment_reference = btrim(p_payment_reference);

  if found then
    select array_agg(i.accrual_id order by i.accrual_id) into v_existing_ids
    from public.rider_compensation_settlement_items i
    where i.organization_id = v_org and i.settlement_id = v_settlement.id;

    if v_settlement.rider_id = p_rider_id
       and v_existing_ids = (select array_agg(x order by x) from unnest(p_accrual_ids) x)
       and v_settlement.payment_method = p_payment_method then
      return jsonb_build_object(
        'ok', true, 'already_recorded', true,
        'settlement_id', v_settlement.id, 'rider_id', p_rider_id,
        'amount_cents', v_settlement.amount_cents, 'currency', v_settlement.currency,
        'paid_at', v_settlement.paid_at, 'payment_reference', v_settlement.payment_reference,
        'accrual_count', cardinality(p_accrual_ids)
      );
    end if;
    raise exception 'payment_reference_already_used_for_different_settlement'
      using errcode = '23505';
  end if;

  perform 1 from public.riders
  where id = p_rider_id and organization_id = v_org
  for update;

  if not found then
    raise exception 'rider_not_in_platform_organization' using errcode = '42501';
  end if;

  perform 1 from public.rider_compensation_accruals
  where organization_id = v_org and rider_id = p_rider_id
    and id = any(p_accrual_ids) and status = 'approved'
  for update;

  select count(*), coalesce(sum(total_pay_cents), 0)
    into v_count, v_total
  from public.rider_compensation_accruals
  where organization_id = v_org and rider_id = p_rider_id
    and id = any(p_accrual_ids) and status = 'approved';

  if v_count <> cardinality(p_accrual_ids) then
    raise exception 'all_accruals_must_be_approved_and_belong_to_rider'
      using errcode = '23514';
  end if;
  if v_total <= 0 then
    raise exception 'settlement_amount_must_be_positive' using errcode = '23514';
  end if;

  insert into public.rider_compensation_settlements(
    organization_id, rider_id, amount_cents, payment_method,
    payment_reference, status, paid_at, recorded_by, notes
  )
  values (
    v_org, p_rider_id, v_total, p_payment_method,
    btrim(p_payment_reference), 'paid', now(), v_uid,
    nullif(btrim(coalesce(p_notes, '')), '')
  )
  returning * into v_settlement;

  insert into public.rider_compensation_settlement_items(
    organization_id, settlement_id, rider_id, accrual_id, amount_cents
  )
  select v_org, v_settlement.id, p_rider_id, a.id, a.total_pay_cents
  from public.rider_compensation_accruals a
  where a.organization_id = v_org and a.rider_id = p_rider_id
    and a.id = any(p_accrual_ids) and a.status = 'approved';

  get diagnostics v_inserted = row_count;
  if v_inserted <> cardinality(p_accrual_ids) then
    raise exception 'settlement_item_count_mismatch' using errcode = '40001';
  end if;

  insert into public.audit_log(
    organization_id, actor_user_id, action, entity_type, entity_id, details
  )
  values (
    v_org, v_uid, 'rider.compensation.settled',
    'rider_compensation_settlement', v_settlement.id::text,
    jsonb_build_object(
      'rider_id', p_rider_id, 'amount_cents', v_total,
      'accrual_ids', to_jsonb(p_accrual_ids),
      'payment_method', p_payment_method,
      'payment_reference', btrim(p_payment_reference)
    )
  );

  return jsonb_build_object(
    'ok', true, 'settlement_id', v_settlement.id,
    'rider_id', p_rider_id, 'amount_cents', v_total,
    'currency', 'MXN', 'paid_at', v_settlement.paid_at,
    'payment_reference', v_settlement.payment_reference,
    'accrual_count', v_inserted
  );
end;
$function$;

commit;
