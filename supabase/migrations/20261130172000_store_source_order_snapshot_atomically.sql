CREATE OR REPLACE FUNCTION public.create_integration_delivery_order(p_credential_id uuid, p_quote_id uuid, p_source_order_id text, p_order jsonb)
 RETURNS delivery_orders
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_credential public.integration_credentials%rowtype;
  v_installation public.integration_installations%rowtype;
  v_merchant public.merchants%rowtype;
  v_location public.merchant_locations%rowtype;
  v_quote public.delivery_quotes%rowtype;
  v_order public.delivery_orders%rowtype;
  v_app_code text;
  v_vertical text;
  v_now timestamptz := clock_timestamp();
  v_scheduled_at timestamptz;
  v_status text := 'pending';
begin
  if coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  ) is distinct from 'service_role' then
    raise exception 'service_role_required' using errcode='42501';
  end if;

  if p_source_order_id is null or length(btrim(p_source_order_id)) not between 1 and 160
     or p_order is null or jsonb_typeof(p_order) <> 'object'
     or jsonb_typeof(p_order->'delivery_address') <> 'object' then
    raise exception 'invalid_delivery_request' using errcode='22023';
  end if;
  if p_order ? 'stops' then
    raise exception 'multi_stop_not_supported_yet' using errcode='0A000';
  end if;
  if coalesce(length(btrim(p_order->>'recipient_name')),0) > 120
     or coalesce(length(btrim(p_order->>'recipient_phone')),0) > 40 then
    raise exception 'invalid_recipient' using errcode='22023';
  end if;

  select * into v_credential
  from public.integration_credentials
  where id=p_credential_id and status='active'
    and (expires_at is null or expires_at>v_now)
    and 'deliveries:create'=any(scopes)
  for share;
  if not found then
    raise exception 'integration_credential_invalid_or_scope_missing' using errcode='42501';
  end if;

  select * into v_installation
  from public.integration_installations
  where id=v_credential.installation_id
    and merchant_id=v_credential.merchant_id
    and location_id=v_credential.location_id
    and status='active';
  if not found then raise exception 'integration_installation_inactive' using errcode='42501'; end if;

  select a.app_code into v_app_code
  from public.integration_apps a
  where a.id=v_installation.integration_app_id and a.status='active';
  if not found then raise exception 'integration_app_inactive' using errcode='42501'; end if;

  v_vertical := coalesce(nullif(lower(btrim(p_order->>'source_vertical')),''),'delivery');
  if v_vertical not in ('delivery','market') then
    raise exception 'invalid_source_vertical' using errcode='22023';
  end if;
  if v_vertical='market' and v_app_code <> 'ofertzone' then
    raise exception 'market_vertical_requires_ofertzone_integration' using errcode='42501';
  end if;

  select * into v_merchant from public.merchants
  where id=v_credential.merchant_id and status='active';
  if not found then raise exception 'integration_merchant_inactive' using errcode='42501'; end if;

  select * into v_location from public.merchant_locations
  where id=v_credential.location_id
    and merchant_id=v_credential.merchant_id
    and status='active';
  if not found then raise exception 'integration_branch_inactive' using errcode='42501'; end if;

  if exists (
    select 1 from public.external_order_links
    where credential_id=v_credential.id and source_order_id=p_source_order_id
  ) then
    raise exception 'external_order_already_linked' using errcode='23505';
  end if;

  select * into v_quote
  from public.delivery_quotes
  where id=p_quote_id
    and merchant_id=v_credential.merchant_id
    and organization_id=v_merchant.organization_id
  for update;
  if not found or v_quote.status <> 'quoted' or v_quote.expires_at <= v_now then
    raise exception 'quote_invalid_expired_or_already_used' using errcode='23514';
  end if;

  if coalesce(p_order->>'scheduled_at','') <> '' then
    v_scheduled_at := (p_order->>'scheduled_at')::timestamptz;
    if v_scheduled_at <= v_now then
      raise exception 'scheduled_at_must_be_future' using errcode='22023';
    end if;
    v_status := 'scheduled';
  end if;

  insert into public.delivery_orders (
    organization_id, merchant_id, pickup_location_id, order_code,
    delivery_mode, service_type, cargo_description, cargo_weight_kg,
    cargo_volume_m3, fragile, pickup_address, delivery_address,
    recipient_name, recipient_phone, scheduled_at, status, quote_id, source_order_snapshot
  ) values (
    v_merchant.organization_id, v_merchant.id, v_location.id,
    'SA-' || upper(substr(replace(gen_random_uuid()::text,'-',''),1,12)),
    v_quote.delivery_mode, v_quote.service_type,
    nullif(p_order->>'cargo_description',''),
    nullif(p_order->>'cargo_weight_kg','')::numeric,
    nullif(p_order->>'cargo_volume_m3','')::numeric,
    coalesce((p_order->>'fragile')::boolean,false),
    v_location.address, p_order->'delivery_address',
    nullif(btrim(p_order->>'recipient_name'), ''),
    nullif(btrim(p_order->>'recipient_phone'), ''),
    v_scheduled_at, v_status, v_quote.id, p_order
  ) returning * into v_order;

  insert into public.external_order_links(
    credential_id, source_order_id, delivery_order_id, source_payload_hash,
    source_system, source_vertical
  ) values (
    v_credential.id, p_source_order_id, v_order.id,
    encode(extensions.digest(convert_to(p_order::text,'UTF8'),'sha256'),'hex'),
    v_app_code, v_vertical
  );

  if v_status = 'pending' then
    perform app_private.dispatch_integration_delivery_order(v_order.id, 45);
  end if;

  update public.integration_credentials
  set last_used_at=v_now
  where id=v_credential.id;

  return v_order;
end;
$function$
