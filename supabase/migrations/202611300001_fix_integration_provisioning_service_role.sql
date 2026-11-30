create or replace function public.provision_integration_merchant(
 p_app_code text,p_external_account_id text,p_external_branch_id text,p_legal_name text,p_trade_name text,p_branch_name text,p_address jsonb,
 p_latitude numeric default null,p_longitude numeric default null,p_contact_name text default null,p_contact_phone text default null,
 p_environment text default 'production',p_installation_name text default 'Rice Box POS'
) returns table(merchant_id uuid,merchant_org_id uuid,branch_id uuid,installation_id uuid,onboarding_status text)
language plpgsql security definer set search_path=''
as $function$
declare v_app public.integration_apps%rowtype; v_platform_org uuid; v_org uuid; v_merchant uuid; v_branch uuid; v_install uuid;
begin
 if coalesce(auth.role(),current_setting('request.jwt.claim.role',true),(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role')) is distinct from 'service_role' then raise exception 'service_role_required' using errcode='42501'; end if;
 if nullif(btrim(p_app_code),'') is null or nullif(btrim(p_external_account_id),'') is null or nullif(btrim(p_external_branch_id),'') is null or nullif(btrim(p_legal_name),'') is null or nullif(btrim(p_trade_name),'') is null or nullif(btrim(p_branch_name),'') is null then raise exception 'required_fields_missing' using errcode='22023'; end if;
 if p_address is null or jsonb_typeof(p_address)<>'object' or p_address='{}'::jsonb then raise exception 'valid_branch_address_required' using errcode='22023'; end if;
 if p_environment not in ('sandbox','production') then raise exception 'invalid_environment' using errcode='22023'; end if;
 select * into v_app from public.integration_apps where app_code=p_app_code for share;
 if not found or v_app.status not in ('active','pending') then raise exception 'integration_app_not_active' using errcode='55000'; end if;
 if exists(select 1 from public.integration_installations where integration_app_id=v_app.id and external_account_id=p_external_account_id and external_branch_id=p_external_branch_id) then raise exception 'external_branch_already_registered' using errcode='23505'; end if;
 select id into v_platform_org from public.organizations where organization_type='platform' order by created_at limit 1;
 if v_platform_org is null then raise exception 'platform_organization_missing' using errcode='55000'; end if;
 insert into public.organizations(legal_name,display_name,organization_type,status) values(p_legal_name,p_trade_name,'merchant','active') returning id into v_org;
 insert into public.merchants(organization_id,merchant_org_id,legal_name,trade_name,status) values(v_platform_org,v_org,p_legal_name,p_trade_name,'pending') returning id into v_merchant;
 insert into public.merchant_locations(organization_id,merchant_id,name,address,latitude,longitude,contact_name,contact_phone,status) values(v_platform_org,v_merchant,p_branch_name,p_address,p_latitude,p_longitude,p_contact_name,p_contact_phone,'inactive') returning id into v_branch;
 insert into public.integration_installations(integration_app_id,merchant_id,location_id,external_account_id,external_branch_id,installation_name,environment,status) values(v_app.id,v_merchant,v_branch,p_external_account_id,p_external_branch_id,coalesce(nullif(btrim(p_installation_name),''),'Rice Box POS'),p_environment,'pending') returning id into v_install;
 return query select v_merchant,v_org,v_branch,v_install,'pending'::text;
end;$function$;

create or replace function public.provision_integration_branch(
 p_merchant_id uuid,p_app_code text,p_external_branch_id text,p_branch_name text,p_address jsonb,p_latitude numeric default null,p_longitude numeric default null,
 p_contact_name text default null,p_contact_phone text default null,p_environment text default 'production',p_installation_name text default 'Rice Box POS'
) returns table(merchant_id uuid,branch_id uuid,installation_id uuid,onboarding_status text)
language plpgsql security definer set search_path=''
as $function$
declare v_app public.integration_apps%rowtype; v_merchant public.merchants%rowtype; v_branch uuid; v_install uuid; v_external_account text;
begin
 if coalesce(auth.role(),current_setting('request.jwt.claim.role',true),(nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role')) is distinct from 'service_role' then raise exception 'service_role_required' using errcode='42501'; end if;
 if nullif(btrim(p_external_branch_id),'') is null or nullif(btrim(p_branch_name),'') is null or p_address is null or jsonb_typeof(p_address)<>'object' or p_address='{}'::jsonb then raise exception 'branch_fields_invalid' using errcode='22023'; end if;
 if p_environment not in ('sandbox','production') then raise exception 'invalid_environment' using errcode='22023'; end if;
 select * into v_app from public.integration_apps where app_code=p_app_code and status in ('active','pending'); if not found then raise exception 'integration_app_not_active' using errcode='55000'; end if;
 select * into v_merchant from public.merchants where id=p_merchant_id for update; if not found then raise exception 'merchant_not_found' using errcode='P0002'; end if;
 select external_account_id into v_external_account from public.integration_installations where integration_app_id=v_app.id and merchant_id=p_merchant_id order by created_at limit 1;
 if v_external_account is null then raise exception 'merchant_has_no_installation_for_app' using errcode='55000'; end if;
 if exists(select 1 from public.integration_installations where integration_app_id=v_app.id and external_account_id=v_external_account and external_branch_id=p_external_branch_id) then raise exception 'external_branch_already_registered' using errcode='23505'; end if;
 insert into public.merchant_locations(organization_id,merchant_id,name,address,latitude,longitude,contact_name,contact_phone,status) values(v_merchant.organization_id,p_merchant_id,p_branch_name,p_address,p_latitude,p_longitude,p_contact_name,p_contact_phone,'inactive') returning id into v_branch;
 insert into public.integration_installations(integration_app_id,merchant_id,location_id,external_account_id,external_branch_id,installation_name,environment,status) values(v_app.id,p_merchant_id,v_branch,v_external_account,p_external_branch_id,coalesce(nullif(btrim(p_installation_name),''),'Rice Box POS'),p_environment,'pending') returning id into v_install;
 return query select p_merchant_id,v_branch,v_install,'pending'::text;
end;$function$;