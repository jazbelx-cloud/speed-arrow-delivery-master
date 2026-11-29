-- SPEED ARROW: private rider payout details and profile photo
alter table public.riders add column if not exists profile_photo_path text;

create table if not exists public.rider_payout_accounts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id),
  rider_id uuid not null unique references public.riders(id) on delete cascade,
  bank_name text not null,
  account_holder text not null,
  clabe text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rider_payout_bank_name_len check (char_length(bank_name) between 2 and 80),
  constraint rider_payout_holder_len check (char_length(account_holder) between 3 and 120),
  constraint rider_payout_clabe_format check (clabe ~ '^[0-9]{18}$')
);
alter table public.rider_payout_accounts enable row level security;
revoke all on public.rider_payout_accounts from anon, public;
grant select on public.rider_payout_accounts to authenticated;
drop policy if exists rider_payout_select_owner_or_finance on public.rider_payout_accounts;
create policy rider_payout_select_owner_or_finance on public.rider_payout_accounts
for select to authenticated
using (
  exists (
    select 1 from public.riders r
    where r.id = rider_payout_accounts.rider_id
      and r.user_id = (select auth.uid())
  )
  or app_private.is_staff(array['platform_owner','platform_admin','finance'])
);

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('speed-arrow-rider-photos','speed-arrow-rider-photos',false,5242880,array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public=false,file_size_limit=5242880,allowed_mime_types=array['image/jpeg','image/png','image/webp'];

drop policy if exists speed_arrow_rider_photo_insert_own on storage.objects;
create policy speed_arrow_rider_photo_insert_own on storage.objects
for insert to authenticated
with check (bucket_id='speed-arrow-rider-photos' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists speed_arrow_rider_photo_select_own_or_staff on storage.objects;
create policy speed_arrow_rider_photo_select_own_or_staff on storage.objects
for select to authenticated
using (
 bucket_id='speed-arrow-rider-photos'
 and (
  (storage.foldername(name))[1]=(select auth.uid())::text
  or app_private.is_staff(array['platform_owner','platform_admin','dispatcher','support'])
 )
);
drop policy if exists speed_arrow_rider_photo_update_own on storage.objects;
create policy speed_arrow_rider_photo_update_own on storage.objects
for update to authenticated
using (bucket_id='speed-arrow-rider-photos' and (storage.foldername(name))[1]=(select auth.uid())::text)
with check (bucket_id='speed-arrow-rider-photos' and (storage.foldername(name))[1]=(select auth.uid())::text);
drop policy if exists speed_arrow_rider_photo_delete_own on storage.objects;
create policy speed_arrow_rider_photo_delete_own on storage.objects
for delete to authenticated
using (bucket_id='speed-arrow-rider-photos' and (storage.foldername(name))[1]=(select auth.uid())::text);

create or replace function public.save_speed_arrow_rider_private_details(
 p_bank_name text,
 p_account_holder text,
 p_clabe text,
 p_profile_photo_path text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
 v_user_id uuid := auth.uid();
 v_rider public.riders%rowtype;
 v_org_id uuid;
begin
 if v_user_id is null then raise exception 'Authentication required'; end if;
 if length(trim(coalesce(p_bank_name,''))) not between 2 and 80 then raise exception 'Nombre de banco no válido'; end if;
 if length(trim(coalesce(p_account_holder,''))) not between 3 and 120 then raise exception 'Titular de cuenta no válido'; end if;
 if coalesce(p_clabe,'') !~ '^[0-9]{18}$' then raise exception 'La CLABE debe contener exactamente 18 dígitos'; end if;
 select * into v_rider from public.riders where user_id=v_user_id limit 1;
 if not found then raise exception 'Rider profile not found'; end if;
 if p_profile_photo_path is not null and p_profile_photo_path !~ ('^'||v_user_id::text||'/profile-[A-Za-z0-9._-]+$') then
   raise exception 'Invalid profile photo path';
 end if;
 v_org_id := v_rider.organization_id;
 insert into public.rider_payout_accounts(organization_id,rider_id,bank_name,account_holder,clabe)
 values(v_org_id,v_rider.id,trim(p_bank_name),trim(p_account_holder),p_clabe)
 on conflict(rider_id) do update set bank_name=excluded.bank_name,account_holder=excluded.account_holder,clabe=excluded.clabe,updated_at=now();
 if p_profile_photo_path is not null then
   update public.riders set profile_photo_path=p_profile_photo_path,updated_at=now() where id=v_rider.id;
 end if;
 return jsonb_build_object('ok',true,'rider_id',v_rider.id,'photo_saved',p_profile_photo_path is not null,'payout_saved',true);
end;
$$;
revoke all on function public.save_speed_arrow_rider_private_details(text,text,text,text) from public,anon;
grant execute on function public.save_speed_arrow_rider_private_details(text,text,text,text) to authenticated;
