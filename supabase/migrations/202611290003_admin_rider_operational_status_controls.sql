create or replace function public.admin_set_rider_operational_status(
  p_rider_id uuid,
  p_action text,
  p_reason text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_org uuid;
  v_rider public.riders%rowtype;
  v_active_orders integer := 0;
  v_missing_docs text[];
  v_vehicle_issues text[];
begin
  if (select auth.uid()) is null then
    raise exception 'Debes iniciar sesión' using errcode = '42501';
  end if;
  if not app_private.is_staff(array['platform_owner','platform_admin']) then
    raise exception 'No tienes permiso para administrar repartidores' using errcode = '42501';
  end if;
  if p_action not in ('suspend','reactivate') then
    raise exception 'Acción no válida' using errcode = '22023';
  end if;
  if p_action = 'suspend' and nullif(trim(coalesce(p_reason,'')), '') is null then
    raise exception 'Indica el motivo de la suspensión' using errcode = '22023';
  end if;
  v_org := app_private.operator_org_id();
  if v_org is null then
    raise exception 'No se encontró una organización operativa' using errcode = '42501';
  end if;
  select * into v_rider from public.riders
  where id = p_rider_id and organization_id = v_org for update;
  if not found then raise exception 'Repartidor no encontrado' using errcode = 'P0002'; end if;

  if p_action = 'suspend' then
    if v_rider.onboarding_status <> 'approved' then
      raise exception 'Solo se puede suspender un repartidor aprobado' using errcode = '55000';
    end if;
    select count(*) into v_active_orders from public.delivery_orders
    where organization_id = v_org and assigned_rider_id = p_rider_id
      and status in ('assigned','accepted','at_pickup','picked_up','in_transit','at_delivery');
    if v_active_orders > 0 then
      raise exception 'No se puede suspender: el repartidor tiene entregas activas'
        using errcode = '55000', detail = jsonb_build_object('active_orders', v_active_orders)::text;
    end if;
    if exists (select 1 from public.delivery_routes where organization_id=v_org and rider_id=p_rider_id and status in ('assigned','in_progress')) then
      raise exception 'No se puede suspender: el repartidor tiene una ruta activa' using errcode = '55000';
    end if;
    update public.riders set onboarding_status='suspended',availability_status='offline',updated_at=now()
    where id=p_rider_id and organization_id=v_org;
    update public.vehicles set status='inactive',route_enabled=false,updated_at=now()
    where organization_id=v_org and rider_id=p_rider_id;
  else
    if v_rider.onboarding_status <> 'suspended' then
      raise exception 'Solo se puede reactivar un repartidor suspendido' using errcode = '55000';
    end if;
    select array_agg(req.document_type order by req.document_type) into v_missing_docs
    from (values ('identity_verified'),('platform_work_contract'),('contract_acceptance'),('safety_training'),('vehicle_registration'),('vehicle_insurance')) req(document_type)
    where not exists (select 1 from public.rider_compliance_files f where f.organization_id=v_org and f.rider_id=p_rider_id
      and f.document_type=req.document_type and f.verification_status='verified' and (f.expires_at is null or f.expires_at>=current_date));
    select array_agg(distinct issue order by issue) into v_vehicle_issues
    from public.vehicles v cross join lateral (
      select unnest(array[
        case when v.status='maintenance' then 'vehicle_in_maintenance' end,
        case when v.insurance_status<>'verified' then 'vehicle_insurance_not_verified' end,
        case when v.insurance_expires_at is not null and v.insurance_expires_at<current_date then 'vehicle_insurance_expired' end,
        case when v.roadworthy_verified_at is null then 'roadworthiness_not_verified' end,
        case when v.last_safety_inspection_at is null then 'safety_inspection_missing' end,
        case when v.next_safety_inspection_at is null or v.next_safety_inspection_at::date<current_date then 'safety_inspection_expired_or_missing' end,
        case when v.vehicle_type in ('motorcycle','car','suv','minivan','van','cargo') and not exists (
          select 1 from public.rider_compliance_files f where f.organization_id=v_org and f.rider_id=p_rider_id
          and f.document_type='driver_license' and f.verification_status='verified' and (f.expires_at is null or f.expires_at>=current_date)
        ) then 'driver_license_missing_or_unverified' end
      ]) issue
    ) issues where v.organization_id=v_org and v.rider_id=p_rider_id and issue is not null;
    if not exists (select 1 from public.vehicles where organization_id=v_org and rider_id=p_rider_id) then
      raise exception 'No se puede reactivar: no tiene vehículo registrado' using errcode='23514';
    end if;
    if coalesce(array_length(v_missing_docs,1),0)>0 or coalesce(array_length(v_vehicle_issues,1),0)>0 then
      raise exception 'No se puede reactivar: expediente o vehículo incompleto'
        using errcode='23514', detail=jsonb_build_object('missing_documents',coalesce(to_jsonb(v_missing_docs),'[]'::jsonb),'vehicle_issues',coalesce(to_jsonb(v_vehicle_issues),'[]'::jsonb))::text;
    end if;
    update public.riders set onboarding_status='approved',availability_status='offline',updated_at=now()
    where id=p_rider_id and organization_id=v_org;
    update public.vehicles set status='active',route_enabled=true,updated_at=now()
    where organization_id=v_org and rider_id=p_rider_id;
  end if;

  insert into public.audit_log(organization_id,actor_user_id,action,entity_type,entity_id,details)
  values(v_org,(select auth.uid()),case when p_action='suspend' then 'rider.suspended' else 'rider.reactivated' end,
    'rider',p_rider_id::text,jsonb_build_object('action',p_action,'reason',nullif(trim(coalesce(p_reason,'')),'')));
  return jsonb_build_object('success',true,'rider_id',p_rider_id,'action',p_action,
    'onboarding_status',case when p_action='suspend' then 'suspended' else 'approved' end,'availability_status','offline');
end;
$function$;
revoke all on function public.admin_set_rider_operational_status(uuid,text,text) from public;
grant execute on function public.admin_set_rider_operational_status(uuid,text,text) to authenticated;
