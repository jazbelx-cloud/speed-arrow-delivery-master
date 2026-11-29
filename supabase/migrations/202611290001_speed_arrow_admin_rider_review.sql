-- SPEED ARROW: secure owner/admin review of rider applications.
-- Applied to Supabase production after owner authorization; keep this file as migration source.

create or replace function public.admin_list_rider_applications(p_status text default 'all')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_org uuid;
  v_result jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'Debes iniciar sesión' using errcode = '42501';
  end if;
  if not app_private.is_staff(array['platform_owner','platform_admin']) then
    raise exception 'No tienes permiso para revisar solicitudes de repartidor' using errcode = '42501';
  end if;
  if coalesce(p_status, 'all') not in ('all','applicant','under_review','approved','rejected','suspended') then
    raise exception 'Filtro de estado no válido' using errcode = '22023';
  end if;

  v_org := app_private.operator_org_id();
  if v_org is null then
    raise exception 'No se encontró una organización operativa para este usuario' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(item order by item->>'created_at' desc), '[]'::jsonb)
    into v_result
  from (
    select jsonb_build_object(
      'rider_id', r.id,
      'user_id', r.user_id,
      'legal_name', r.legal_name,
      'phone', r.phone,
      'onboarding_status', r.onboarding_status,
      'availability_status', r.availability_status,
      'created_at', r.created_at,
      'vehicles', coalesce((
        select jsonb_agg(jsonb_build_object(
          'vehicle_id', v.id,
          'vehicle_type', v.vehicle_type,
          'registration_number', v.registration_number,
          'make', v.make,
          'model', v.model,
          'model_year', v.model_year,
          'status', v.status,
          'route_enabled', v.route_enabled
        ) order by v.created_at)
        from public.vehicles v
        where v.organization_id = r.organization_id and v.rider_id = r.id
      ), '[]'::jsonb)
    ) as item
    from public.riders r
    where r.organization_id = v_org
      and (coalesce(p_status, 'all') = 'all' or r.onboarding_status = coalesce(p_status, 'all'))
  ) rows;

  return jsonb_build_object('success', true, 'applications', v_result);
end;
$function$;

create or replace function public.admin_review_rider_application(
  p_rider_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_org uuid;
  v_rider public.riders%rowtype;
  v_vehicle_count integer;
begin
  if (select auth.uid()) is null then
    raise exception 'Debes iniciar sesión' using errcode = '42501';
  end if;
  if not app_private.is_staff(array['platform_owner','platform_admin']) then
    raise exception 'No tienes permiso para aprobar o rechazar repartidores' using errcode = '42501';
  end if;
  if p_decision not in ('approve','reject') then
    raise exception 'La decisión debe ser approve o reject' using errcode = '22023';
  end if;
  if p_decision = 'reject' and nullif(trim(coalesce(p_reason,'')), '') is null then
    raise exception 'Indica el motivo del rechazo' using errcode = '22023';
  end if;

  v_org := app_private.operator_org_id();
  if v_org is null then
    raise exception 'No se encontró una organización operativa para este usuario' using errcode = '42501';
  end if;

  select * into v_rider
  from public.riders
  where id = p_rider_id and organization_id = v_org
  for update;
  if not found then
    raise exception 'Solicitud de repartidor no encontrada' using errcode = 'P0002';
  end if;
  if v_rider.onboarding_status not in ('applicant','under_review') then
    raise exception 'La solicitud ya fue resuelta o no admite revisión' using errcode = '55000';
  end if;

  select count(*) into v_vehicle_count
  from public.vehicles
  where organization_id = v_org and rider_id = p_rider_id;
  if v_vehicle_count = 0 then
    raise exception 'No se puede aprobar: el repartidor no tiene vehículo registrado' using errcode = '23514';
  end if;

  if p_decision = 'approve' then
    update public.riders
      set onboarding_status = 'approved', availability_status = 'offline', updated_at = now()
      where id = p_rider_id and organization_id = v_org;
    update public.vehicles
      set status = 'active', route_enabled = true, updated_at = now()
      where organization_id = v_org and rider_id = p_rider_id;
  else
    update public.riders
      set onboarding_status = 'rejected', availability_status = 'offline', updated_at = now()
      where id = p_rider_id and organization_id = v_org;
    update public.vehicles
      set status = 'inactive', route_enabled = false, updated_at = now()
      where organization_id = v_org and rider_id = p_rider_id;
  end if;

  insert into public.audit_log(organization_id, actor_user_id, action, entity_type, entity_id, details)
  values (
    v_org,
    (select auth.uid()),
    case when p_decision = 'approve' then 'rider.application.approved' else 'rider.application.rejected' end,
    'rider',
    p_rider_id::text,
    jsonb_build_object('decision', p_decision, 'reason', nullif(trim(coalesce(p_reason,'')), ''))
  );

  return jsonb_build_object(
    'success', true,
    'rider_id', p_rider_id,
    'decision', p_decision,
    'onboarding_status', case when p_decision = 'approve' then 'approved' else 'rejected' end,
    'vehicle_status', case when p_decision = 'approve' then 'active' else 'inactive' end,
    'route_enabled', p_decision = 'approve'
  );
end;
$function$;

revoke all on function public.admin_list_rider_applications(text) from public, anon;
revoke all on function public.admin_review_rider_application(uuid,text,text) from public, anon;
grant execute on function public.admin_list_rider_applications(text) to authenticated;
grant execute on function public.admin_review_rider_application(uuid,text,text) to authenticated;
