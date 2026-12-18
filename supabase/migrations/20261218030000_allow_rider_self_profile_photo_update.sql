-- Allow a rider to update only their own profile photo path.
-- All other protected rider fields remain guarded.
create or replace function app_private.riders_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null or app_private.is_staff(array['platform_owner','platform_admin','dispatcher']) then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.user_id is distinct from uid
       or new.onboarding_status <> 'applicant'
       or new.availability_status <> 'offline' then
      raise exception 'Alta de repartidor no autorizada' using errcode = '42501';
    end if;
    return new;
  end if;

  if new.user_id is distinct from old.user_id
     or new.organization_id is distinct from old.organization_id
     or new.onboarding_status is distinct from old.onboarding_status
     or (to_jsonb(new) - array['legal_name','phone','availability_status','profile_photo_path','updated_at'])
        is distinct from
        (to_jsonb(old) - array['legal_name','phone','availability_status','profile_photo_path','updated_at']) then
    raise exception 'El repartidor solo puede modificar nombre, teléfono y fotografía de perfil' using errcode = '42501';
  end if;

  if new.availability_status is distinct from old.availability_status then
    if old.onboarding_status <> 'approved' or new.availability_status = 'busy' then
      raise exception 'Cambio de disponibilidad no permitido' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$function$;
