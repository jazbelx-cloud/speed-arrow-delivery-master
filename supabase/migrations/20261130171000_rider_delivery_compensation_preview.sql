create or replace function public.my_rider_delivery_compensation_preview(p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rider public.riders%rowtype;
  v_order public.delivery_orders%rowtype;
  v_metric public.delivery_order_route_metrics%rowtype;
  v_version public.rider_compensation_versions%rowtype;
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'authentication_required' using errcode='42501';
  end if;
  select * into v_rider
  from public.riders
  where user_id=auth.uid() and onboarding_status='approved'
  limit 1;
  if not found then raise exception 'approved_rider_required' using errcode='42501'; end if;
  select * into v_order
  from public.delivery_orders
  where id=p_order_id and assigned_rider_id=v_rider.id
    and status in ('assigned','accepted','at_pickup','picked_up','in_transit','at_delivery','delivered')
  limit 1;
  if not found then raise exception 'delivery_not_assigned_to_rider' using errcode='42501'; end if;
  select * into v_metric
  from public.delivery_order_route_metrics
  where organization_id=v_order.organization_id and order_id=v_order.id
  limit 1;
  if not found then
    return jsonb_build_object('eligible',false,'reason','route_metric_pending','order_id',v_order.id);
  end if;
  select v.* into v_version
  from public.rider_compensation_versions v
  join public.rider_compensation_plans p on p.id=v.plan_id
  where p.organization_id=v_order.organization_id and p.status='active' and v.status='published'
    and (v.effective_from is null or v.effective_from<=now())
    and (v.effective_to is null or v.effective_to>now())
  order by v.effective_from desc nulls last,v.version_number desc
  limit 1;
  if not found then
    return jsonb_build_object('eligible',false,'reason','no_active_published_compensation_policy','order_id',v_order.id);
  end if;
  v_result:=app_private.compute_rider_compensation(v_version.id,v_metric.distance_meters::numeric/1000,v_metric.source_vertical);
  return v_result || jsonb_build_object('order_id',v_order.id,'vertical',v_metric.source_vertical,'distance_km',v_metric.distance_meters::numeric/1000,'estimated',v_order.status<>'delivered');
end;
$$;
revoke all on function public.my_rider_delivery_compensation_preview(uuid) from public,anon;
grant execute on function public.my_rider_delivery_compensation_preview(uuid) to authenticated;
