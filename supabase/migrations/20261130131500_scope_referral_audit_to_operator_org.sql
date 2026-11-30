-- Restrict referral audit reads to the authenticated operator's organization.
create or replace function public.admin_list_rider_referral_events(p_referral_id uuid default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_org uuid; v_result jsonb;
begin
  if (select auth.uid()) is null or not app_private.is_staff(array['platform_owner','platform_admin']) then
    raise exception 'not_allowed' using errcode='42501';
  end if;
  v_org := app_private.operator_org_id();
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',e.id,'referral_id',e.referral_id,'event_type',e.event_type,
    'previous_status',e.previous_status,'new_status',e.new_status,
    'actor_user_id',e.actor_user_id,'notes',e.notes,
    'payment_reference',e.payment_reference,'metadata',e.metadata,'created_at',e.created_at
  ) order by e.created_at desc),'[]'::jsonb)
  into v_result
  from public.rider_referral_events e
  where e.organization_id=v_org and (p_referral_id is null or e.referral_id=p_referral_id);
  return v_result;
end;
$$;
revoke all on function public.admin_list_rider_referral_events(uuid) from public, anon;
grant execute on function public.admin_list_rider_referral_events(uuid) to authenticated;
