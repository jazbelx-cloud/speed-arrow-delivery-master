create or replace function app_private.try_record_rider_compensation_from_route(p_order_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
 v_order public.delivery_orders%rowtype; v_metric public.delivery_order_route_metrics%rowtype;
 v_version public.rider_compensation_versions%rowtype; v_calc jsonb; v_vertical text; v_distance_km numeric;
begin
 if p_order_id is null then return jsonb_build_object('ok',false,'reason','missing_order_id'); end if;
 select * into v_order from public.delivery_orders where id=p_order_id;
 if not found or v_order.status <> 'delivered' or v_order.assigned_rider_id is null then return jsonb_build_object('ok',false,'reason','order_not_completed_or_unassigned'); end if;
 select * into v_metric from public.delivery_order_route_metrics where organization_id=v_order.organization_id and order_id=v_order.id;
 if not found then return jsonb_build_object('ok',false,'reason','route_metric_missing'); end if;
 v_vertical:=lower(coalesce(v_order.source_order_snapshot->>'source_vertical',''));
 if v_vertical not in ('delivery','market') then
   if v_order.delivery_mode='individual' and v_order.service_type='standard' then v_vertical:='delivery';
   else v_vertical:=lower(coalesce(v_metric.source_vertical,'delivery')); end if;
 end if;
 if v_vertical not in ('delivery','market') or v_metric.distance_meters is null or v_metric.distance_meters<=0 then return jsonb_build_object('ok',false,'reason','invalid_route_metric'); end if;
 if exists(select 1 from public.rider_compensation_accruals where organization_id=v_order.organization_id and order_id=v_order.id) then return jsonb_build_object('ok',true,'already_recorded',true); end if;
 select v.* into v_version from public.rider_compensation_versions v join public.rider_compensation_plans p on p.id=v.plan_id
 where p.organization_id=v_order.organization_id and p.status='active' and v.status='published' and (v.effective_from is null or v.effective_from<=now()) and (v.effective_to is null or v.effective_to>now())
 order by v.effective_from desc nulls last,v.version_number desc limit 1;
 if not found then return jsonb_build_object('ok',false,'reason','no_active_published_compensation_policy'); end if;
 v_distance_km:=v_metric.distance_meters::numeric/1000;
 v_calc:=app_private.compute_rider_compensation(v_version.id,v_distance_km,v_vertical);
 if coalesce((v_calc->>'eligible')::boolean,false) is not true then return jsonb_build_object('ok',false,'reason',coalesce(v_calc->>'reason','ineligible_distance')); end if;
 insert into public.rider_compensation_accruals(organization_id,order_id,rider_id,compensation_version_id,vertical,distance_km,route_provider,route_reference,route_evidence,base_pay_cents,market_bonus_cents,total_pay_cents,currency,calculation)
 values(v_order.organization_id,v_order.id,v_order.assigned_rider_id,v_version.id,v_vertical,v_distance_km,v_metric.provider,v_metric.id::text,
 jsonb_build_object('route_metric_id',v_metric.id,'source_system',v_metric.source_system,'source_vertical',v_vertical,'metric_source_vertical',v_metric.source_vertical,'profile',v_metric.profile,'distance_meters',v_metric.distance_meters,'duration_seconds',v_metric.duration_seconds,'origin',v_metric.origin,'destination',v_metric.destination,'route_evidence',v_metric.route_evidence,'calculated_at',v_metric.calculated_at),
 (v_calc->>'base_pay_cents')::bigint,(v_calc->>'market_bonus_cents')::bigint,(v_calc->>'total_rider_pay_cents')::bigint,'MXN',v_calc)
 on conflict(organization_id,order_id) do nothing;
 return jsonb_build_object('ok',true,'recorded',true,'vertical',v_vertical,'distance_km',v_distance_km);
end;$function$;

create or replace function public.my_rider_delivery_compensation_preview(p_order_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_rider public.riders%rowtype; v_order public.delivery_orders%rowtype; v_metric public.delivery_order_route_metrics%rowtype; v_version public.rider_compensation_versions%rowtype; v_vertical text; v_result jsonb;
begin
 if auth.uid() is null then raise exception 'authentication_required' using errcode='42501'; end if;
 select * into v_rider from public.riders where user_id=auth.uid() and onboarding_status='approved' limit 1;
 if not found then raise exception 'approved_rider_required' using errcode='42501'; end if;
 select * into v_order from public.delivery_orders where id=p_order_id and assigned_rider_id=v_rider.id and status in ('assigned','accepted','at_pickup','picked_up','in_transit','at_delivery','delivered') limit 1;
 if not found then raise exception 'delivery_not_assigned_to_rider' using errcode='42501'; end if;
 select * into v_metric from public.delivery_order_route_metrics where organization_id=v_order.organization_id and order_id=v_order.id limit 1;
 if not found then return jsonb_build_object('eligible',false,'reason','route_metric_pending','order_id',v_order.id); end if;
 v_vertical:=lower(coalesce(v_order.source_order_snapshot->>'source_vertical',''));
 if v_vertical not in ('delivery','market') then
   if v_order.delivery_mode='individual' and v_order.service_type='standard' then v_vertical:='delivery';
   else v_vertical:=lower(coalesce(v_metric.source_vertical,'delivery')); end if;
 end if;
 select v.* into v_version from public.rider_compensation_versions v join public.rider_compensation_plans p on p.id=v.plan_id
 where p.organization_id=v_order.organization_id and p.status='active' and v.status='published' and (v.effective_from is null or v.effective_from<=now()) and (v.effective_to is null or v.effective_to>now())
 order by v.effective_from desc nulls last,v.version_number desc limit 1;
 if not found then return jsonb_build_object('eligible',false,'reason','no_active_published_compensation_policy','order_id',v_order.id); end if;
 v_result:=app_private.compute_rider_compensation(v_version.id,v_metric.distance_meters::numeric/1000,v_vertical);
 return v_result || jsonb_build_object('order_id',v_order.id,'vertical',v_vertical,'metric_source_vertical',v_metric.source_vertical,'distance_km',v_metric.distance_meters::numeric/1000,'estimated',v_order.status<>'delivered');
end;$function$;