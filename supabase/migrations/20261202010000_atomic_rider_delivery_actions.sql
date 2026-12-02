-- Atomic rider delivery state and cash-confirmation operations.
-- All writes to delivery_orders and delivery_order_events happen in one transaction.

create or replace function public.rider_confirm_pickup_payment(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.delivery_orders%rowtype;
  v_rider public.riders%rowtype;
  v_snapshot jsonb;
  v_customer_payment jsonb;
  v_pickup_payment jsonb;
  v_expected_products bigint;
  v_pickup_amount bigint;
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'Sesión requerida' using errcode = '42501';
  end if;

  select * into v_order
  from public.delivery_orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Entrega no encontrada' using errcode = 'P0002';
  end if;

  select * into v_rider
  from public.riders
  where id = v_order.assigned_rider_id
    and organization_id = v_order.organization_id
    and user_id = v_uid
  for update;

  if not found or v_rider.onboarding_status is distinct from 'approved' then
    raise exception 'Esta entrega no está asignada a un repartidor autorizado' using errcode = '42501';
  end if;

  v_snapshot := coalesce(v_order.source_order_snapshot, '{}'::jsonb);
  v_customer_payment := coalesce(v_snapshot->'customer_payment', '{}'::jsonb);
  v_pickup_payment := coalesce(v_snapshot->'pickup_payment', '{}'::jsonb);

  if lower(coalesce(v_customer_payment->>'method', '')) <> 'cash'
     or coalesce((v_customer_payment->>'collect_at_delivery')::boolean, true) is false then
    raise exception 'Este pedido no requiere pago en efectivo al restaurante' using errcode = '23514';
  end if;

  v_expected_products := greatest(
    coalesce((v_snapshot->>'order_total_cents')::bigint, 0)
      - coalesce((v_snapshot->>'delivery_fee_cents')::bigint, 0),
    0
  );
  v_pickup_amount := coalesce((v_pickup_payment->>'amount_due_cents')::bigint, 0);

  if coalesce((v_pickup_payment->>'required')::boolean, false) is false
     or v_pickup_amount <= 0
     or v_pickup_amount <> v_expected_products then
    raise exception 'El importe de pago al restaurante no coincide con el total de productos' using errcode = '23514';
  end if;

  if v_pickup_payment->>'status' = 'confirmed' then
    if not exists (
      select 1 from public.delivery_order_events
      where organization_id = v_order.organization_id
        and order_id = v_order.id
        and event_type = 'order.pickup_payment_confirmed'
    ) then
      insert into public.delivery_order_events (
        organization_id, order_id, event_type, from_status, to_status,
        actor_user_id, notes, metadata
      ) values (
        v_order.organization_id, v_order.id, 'order.pickup_payment_confirmed',
        'at_pickup', 'at_pickup', v_uid,
        'Repartidor confirmó pago en efectivo al restaurante antes de recoger',
        jsonb_build_object(
          'amount_cents', v_pickup_amount,
          'currency', coalesce(v_pickup_payment->>'currency', 'MXN'),
          'confirmation_method', 'rider_attestation',
          'rider_id', v_rider.id,
          'reconciled_missing_event', true
        )
      );
    end if;
    return jsonb_build_object('ok', true, 'already_confirmed', true, 'amount_cents', v_pickup_amount);
  end if;

  if v_order.status <> 'at_pickup' then
    raise exception 'Solo puedes confirmar el pago cuando ya llegaste al restaurante' using errcode = '23514';
  end if;

  v_snapshot := jsonb_set(
    v_snapshot,
    '{pickup_payment}',
    v_pickup_payment || jsonb_build_object(
      'status', 'confirmed',
      'confirmed_at', v_now,
      'confirmed_by_rider_id', v_rider.id,
      'confirmation_method', 'rider_attestation'
    ),
    true
  );

  update public.delivery_orders
  set source_order_snapshot = v_snapshot,
      updated_at = v_now
  where id = v_order.id
    and organization_id = v_order.organization_id
    and assigned_rider_id = v_rider.id
    and status = 'at_pickup';

  if not found then
    raise exception 'No se pudo confirmar el pago; actualiza el pedido' using errcode = '40001';
  end if;

  insert into public.delivery_order_events (
    organization_id, order_id, event_type, from_status, to_status,
    actor_user_id, notes, metadata
  ) values (
    v_order.organization_id, v_order.id, 'order.pickup_payment_confirmed',
    'at_pickup', 'at_pickup', v_uid,
    'Repartidor confirmó pago en efectivo al restaurante antes de recoger',
    jsonb_build_object(
      'amount_cents', v_pickup_amount,
      'currency', coalesce(v_pickup_payment->>'currency', 'MXN'),
      'confirmation_method', 'rider_attestation',
      'rider_id', v_rider.id
    )
  );

  return jsonb_build_object('ok', true, 'already_confirmed', false, 'amount_cents', v_pickup_amount, 'confirmed_at', v_now);
end;
$function$;

create or replace function public.rider_advance_delivery_status(
  p_order_id uuid,
  p_next_status text,
  p_collection jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_order public.delivery_orders%rowtype;
  v_rider public.riders%rowtype;
  v_snapshot jsonb;
  v_customer_payment jsonb;
  v_pickup_payment jsonb;
  v_collection jsonb;
  v_amount bigint;
  v_cash_due boolean := false;
  v_expected_status text;
  v_updated public.delivery_orders%rowtype;
  v_now timestamptz := now();
begin
  if v_uid is null then
    raise exception 'Sesión requerida' using errcode = '42501';
  end if;

  if p_next_status not in ('accepted','at_pickup','picked_up','in_transit','at_delivery','delivered') then
    raise exception 'Estado de entrega no válido' using errcode = '22023';
  end if;

  select * into v_order
  from public.delivery_orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Entrega no encontrada' using errcode = 'P0002';
  end if;

  select * into v_rider
  from public.riders
  where id = v_order.assigned_rider_id
    and organization_id = v_order.organization_id
    and user_id = v_uid
  for update;

  if not found or v_rider.onboarding_status is distinct from 'approved' then
    raise exception 'Esta entrega no está asignada a un repartidor autorizado' using errcode = '42501';
  end if;

  v_snapshot := coalesce(v_order.source_order_snapshot, '{}'::jsonb);
  v_customer_payment := coalesce(v_snapshot->'customer_payment', '{}'::jsonb);
  v_pickup_payment := coalesce(v_snapshot->'pickup_payment', '{}'::jsonb);

  -- Idempotent recovery if the order was completed but its cash event was absent.
  if p_next_status = 'delivered'
     and v_order.status = 'delivered'
     and v_snapshot->'delivery_collection'->>'status' = 'collected' then
    v_collection := v_snapshot->'delivery_collection';
    if lower(coalesce(v_collection->>'method','')) = 'cash'
       and coalesce((v_collection->>'amount_cents')::bigint, 0) > 0
       and not exists (
         select 1 from public.delivery_order_events
         where organization_id = v_order.organization_id
           and order_id = v_order.id
           and event_type = 'order.cash_collected'
       ) then
      insert into public.delivery_order_events (
        organization_id, order_id, event_type, from_status, to_status,
        actor_user_id, notes, metadata
      ) values (
        v_order.organization_id, v_order.id, 'order.cash_collected',
        'at_delivery', 'delivered', v_uid,
        'Repartidor confirmó cobro en efectivo al cliente',
        jsonb_build_object(
          'amount_cents', (v_collection->>'amount_cents')::bigint,
          'currency', coalesce(v_collection->>'currency','MXN'),
          'collection_method', 'rider_attestation',
          'rider_id', v_rider.id,
          'reconciled_missing_event', true
        )
      );
    end if;
    return jsonb_build_object('ok', true, 'already_completed', true, 'order', jsonb_build_object('id',v_order.id,'status',v_order.status), 'delivery_collection',v_collection);
  end if;

  v_expected_status := case v_order.status
    when 'assigned' then 'accepted'
    when 'accepted' then 'at_pickup'
    when 'at_pickup' then 'picked_up'
    when 'picked_up' then 'in_transit'
    when 'in_transit' then 'at_delivery'
    when 'at_delivery' then 'delivered'
    else null
  end;

  if v_expected_status is distinct from p_next_status then
    raise exception 'La entrega cambió de estado o el paso no corresponde. Actualiza tus entregas.' using errcode = '23514';
  end if;

  if p_next_status = 'picked_up' then
    v_cash_due := lower(coalesce(v_customer_payment->>'method','')) = 'cash'
      and coalesce((v_customer_payment->>'collect_at_delivery')::boolean, true);
    if v_cash_due then
      if coalesce((v_pickup_payment->>'required')::boolean, false) is false
         or coalesce((v_pickup_payment->>'status'),'') <> 'confirmed'
         or coalesce((v_pickup_payment->>'amount_due_cents')::bigint,0)
            <> greatest(coalesce((v_snapshot->>'order_total_cents')::bigint,0)-coalesce((v_snapshot->>'delivery_fee_cents')::bigint,0),0) then
        raise exception 'Primero confirma el pago completo de los productos al restaurante' using errcode = '23514';
      end if;
    end if;
  end if;

  if p_next_status = 'delivered' then
    v_amount := coalesce((v_customer_payment->>'amount_due_cents')::bigint,0);
    v_cash_due := lower(coalesce(v_customer_payment->>'method','')) = 'cash'
      and coalesce((v_customer_payment->>'collect_at_delivery')::boolean, true)
      and v_amount > 0;

    if v_cash_due and (
      coalesce((p_collection->>'cashCollected')::boolean, false) is false
      or coalesce((p_collection->>'amountCents')::bigint, -1) <> v_amount
    ) then
      raise exception 'Confirma el cobro exacto al cliente antes de finalizar. Importe esperado: % MXN', (v_amount::numeric/100)::text using errcode = '23514';
    end if;

    v_collection := jsonb_build_object(
      'status', case when v_cash_due then 'collected' else 'not_required' end,
      'method', case when v_cash_due then 'cash' else coalesce(v_customer_payment->>'method','unknown') end,
      'amount_cents', case when v_cash_due then v_amount else 0 end,
      'currency', coalesce(v_customer_payment->>'currency','MXN'),
      'collected_by_rider_id', v_rider.id,
      'confirmed_at', v_now
    );
    v_snapshot := jsonb_set(v_snapshot, '{delivery_collection}', v_collection, true);
  end if;

  update public.delivery_orders
  set status = p_next_status,
      source_order_snapshot = v_snapshot,
      updated_at = v_now
  where id = v_order.id
    and organization_id = v_order.organization_id
    and assigned_rider_id = v_rider.id
    and status = v_order.status
  returning * into v_updated;

  if not found then
    raise exception 'No se pudo confirmar el cambio; actualiza el pedido y vuelve a intentar' using errcode = '40001';
  end if;

  if p_next_status = 'delivered' and v_cash_due then
    insert into public.delivery_order_events (
      organization_id, order_id, event_type, from_status, to_status,
      actor_user_id, notes, metadata
    ) values (
      v_order.organization_id, v_order.id, 'order.cash_collected',
      'at_delivery', 'delivered', v_uid,
      'Repartidor confirmó cobro en efectivo al cliente',
      jsonb_build_object(
        'amount_cents', v_amount,
        'currency', coalesce(v_customer_payment->>'currency','MXN'),
        'collection_method', 'rider_attestation',
        'rider_id', v_rider.id
      )
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'order', jsonb_build_object('id',v_updated.id,'order_code',v_updated.order_code,'status',v_updated.status,'updated_at',v_updated.updated_at),
    'delivery_collection', coalesce(v_snapshot->'delivery_collection', 'null'::jsonb)
  );
end;
$function$;

-- The preview must resolve the rider profile in the order's organization,
-- not pick an arbitrary profile for a user who belongs to multiple organizations.
create or replace function public.my_rider_delivery_compensation_preview(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_rider public.riders%rowtype;
  v_order public.delivery_orders%rowtype;
  v_metric public.delivery_order_route_metrics%rowtype;
  v_version public.rider_compensation_versions%rowtype;
  v_vertical text;
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode='42501';
  end if;

  select * into v_order
  from public.delivery_orders
  where id = p_order_id
    and status in ('assigned','accepted','at_pickup','picked_up','in_transit','at_delivery','delivered')
  limit 1;

  if not found then
    raise exception 'delivery_not_found' using errcode='P0002';
  end if;

  select * into v_rider
  from public.riders
  where id = v_order.assigned_rider_id
    and organization_id = v_order.organization_id
    and user_id = auth.uid()
    and onboarding_status = 'approved'
  limit 1;

  if not found then
    raise exception 'delivery_not_assigned_to_rider' using errcode='42501';
  end if;

  select * into v_metric
  from public.delivery_order_route_metrics
  where organization_id = v_order.organization_id
    and order_id = v_order.id
  limit 1;

  if not found then
    return jsonb_build_object('eligible',false,'reason','route_metric_pending','order_id',v_order.id);
  end if;

  v_vertical := lower(coalesce(v_order.source_order_snapshot->>'source_vertical',''));
  if v_vertical not in ('delivery','market') then
    if v_order.delivery_mode='individual' and v_order.service_type='standard' then
      v_vertical := 'delivery';
    else
      v_vertical := lower(coalesce(v_metric.source_vertical,'delivery'));
    end if;
  end if;

  select v.* into v_version
  from public.rider_compensation_versions v
  join public.rider_compensation_plans p on p.id=v.plan_id
  where p.organization_id=v_order.organization_id
    and p.status='active'
    and v.status='published'
    and (v.effective_from is null or v.effective_from<=now())
    and (v.effective_to is null or v.effective_to>now())
  order by v.effective_from desc nulls last,v.version_number desc
  limit 1;

  if not found then
    return jsonb_build_object('eligible',false,'reason','no_active_published_compensation_policy','order_id',v_order.id);
  end if;

  v_result := app_private.compute_rider_compensation(
    v_version.id,
    v_metric.distance_meters::numeric/1000,
    v_vertical
  );

  return v_result || jsonb_build_object(
    'order_id',v_order.id,
    'vertical',v_vertical,
    'metric_source_vertical',v_metric.source_vertical,
    'distance_km',v_metric.distance_meters::numeric/1000,
    'estimated',v_order.status<>'delivered'
  );
end;
$function$;

revoke all on function public.rider_confirm_pickup_payment(uuid) from public, anon;
revoke all on function public.rider_advance_delivery_status(uuid,text,jsonb) from public, anon;
grant execute on function public.rider_confirm_pickup_payment(uuid) to authenticated;
grant execute on function public.rider_advance_delivery_status(uuid,text,jsonb) to authenticated;
