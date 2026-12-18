create or replace function public.save_speed_arrow_rider_profile_photo(p_profile_photo_path text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_rider_id uuid;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode='42501';
  end if;
  if p_profile_photo_path is null
     or p_profile_photo_path !~ ('^'||v_user_id::text||'/profile-[A-Za-z0-9._-]+$') then
    raise exception 'Invalid profile photo path' using errcode='22023';
  end if;
  select id into v_rider_id
  from public.riders
  where user_id = v_user_id
  limit 1
  for update;
  if v_rider_id is null then
    raise exception 'Rider profile not found' using errcode='P0002';
  end if;
  update public.riders
  set profile_photo_path = p_profile_photo_path,
      updated_at = now()
  where id = v_rider_id;
  return jsonb_build_object('ok', true, 'rider_id', v_rider_id, 'photo_saved', true);
end;
$$;
revoke all on function public.save_speed_arrow_rider_profile_photo(text) from public;
grant execute on function public.save_speed_arrow_rider_profile_photo(text) to authenticated;
