-- Record trusted integration quote distance as the route evidence used by
-- SPEED ARROW compensation. Historical accruals are created pending review only.
create or replace function app_private.record_integration_quote_route_metric()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_distance_km numeric;
  v_vertical text;
begin
  v_vertical := lower(coalesce(new.source_order_snapshot->>'source_vertical',''));
  if v_vertical not in ('delivery','market') or new.quote_id is null then
    return new;
  end if;

  select nullif(q.input->>'distance_km','')::numeric
    into v_distance_km
  from public.delivery_quotes q
  where q.id = new.quote_id;

  if v_distance_km is null or v_distance_km <= 0 or v_distance_km > 15 then
    return new;
  end if;

  insert into public.delivery_order_route_metrics(
    organization_id, order_id, source_system, source_vertical,
    provider, profile, distance_meters, duration_seconds,
    origin, destination, route_evidence, calculated_at
  )
  values(
    new.organization_id, new.id, 'trusted_integration', v_vertical,
    'source_verified_quote', 'integration_quote_distance',
    round(v_distance_km * 1000)::bigint, null,
    coalesce(new.pickup_address, '{}'::jsonb),
    coalesce(new.delivery_address, '{}'::jsonb),
    jsonb_build_object(
      'evidence_type','trusted_source_quote_distance',
      'quote_id',new.quote_id,
      'distance_km',v_distance_km,
      'source_vertical',v_vertical,
      'source_order_reference',new.source_order_snapshot->>'source_order_reference',
      'source_verified',true
    ),
    now()
  )
  on conflict (organization_id, order_id) do nothing;

  return new;
end;
$function$;

drop trigger if exists delivery_orders_integration_quote_route_metric on public.delivery_orders;
create trigger delivery_orders_integration_quote_route_metric
after insert on public.delivery_orders
for each row execute function app_private.record_integration_quote_route_metric();

-- Reconcile completed trusted integration deliveries that missed their route
-- metric. Accruals stay pending_review; no approval or payment is performed.
insert into public.delivery_order_route_metrics(
  organization_id, order_id, source_system, source_vertical,
  provider, profile, distance_meters, duration_seconds,
  origin, destination, route_evidence, calculated_at
)
select d.organization_id,d.id,'trusted_integration',
       lower(d.source_order_snapshot->>'source_vertical'),
       'source_verified_quote','integration_quote_distance',
       round(nullif(q.input->>'distance_km','')::numeric*1000)::bigint,
       null,coalesce(d.pickup_address,'{}'::jsonb),
       coalesce(d.delivery_address,'{}'::jsonb),
       jsonb_build_object(
         'evidence_type','trusted_source_quote_distance',
         'quote_id',d.quote_id,
         'distance_km',nullif(q.input->>'distance_km','')::numeric,
         'source_vertical',lower(d.source_order_snapshot->>'source_vertical'),
         'source_order_reference',d.source_order_snapshot->>'source_order_reference',
         'source_verified',true,
         'reconciled_after_completion',true
       ),
       now()
from public.delivery_orders d
join public.delivery_quotes q on q.id=d.quote_id
where d.status='delivered'
  and lower(coalesce(d.source_order_snapshot->>'source_vertical','')) in ('delivery','market')
  and nullif(q.input->>'distance_km','') is not null
  and (q.input->>'distance_km')::numeric > 0
  and (q.input->>'distance_km')::numeric <= 15
on conflict (organization_id,order_id) do nothing;

do $function$
declare r record;
begin
  for r in
    select id from public.delivery_orders
    where status='delivered'
      and id in (select order_id from public.delivery_order_route_metrics)
  loop
    perform app_private.try_record_rider_compensation_from_route(r.id);
  end loop;
end;
$function$;
