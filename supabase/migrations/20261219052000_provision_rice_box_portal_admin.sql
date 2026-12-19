-- Provision the single, pre-authorized Rice Box portal administrator after SMS OTP verification.
-- This RPC is service-role-only, phone-bound, idempotent, and atomic.
CREATE OR REPLACE FUNCTION public.provision_rice_box_portal_admin(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user auth.users%rowtype;
  v_membership public.organization_memberships%rowtype;
  v_credential_id uuid;
  v_required_scopes text[] := ARRAY['deliveries:quote','deliveries:create','deliveries:read']::text[];
BEGIN
  IF coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  ) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING errcode='42501';
  END IF;

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id_required' USING errcode='22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('ricebox-portal-admin:' || p_user_id::text, 0));

  SELECT * INTO v_user
  FROM auth.users
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_user.phone IS DISTINCT FROM '+526441883752'
     OR v_user.phone_confirmed_at IS NULL THEN
    RAISE EXCEPTION 'authorized_phone_not_verified' USING errcode='42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.integration_installations ii
    JOIN public.integration_apps ia ON ia.id = ii.integration_app_id
    JOIN public.merchants m ON m.id = ii.merchant_id
    JOIN public.merchant_locations ml ON ml.id = ii.location_id AND ml.merchant_id = m.id
    WHERE ii.id = 'e2c9b8bd-63ea-4f33-8801-003897dd3ee3'::uuid
      AND ii.merchant_id = 'fc6a7a09-adb1-4080-a9da-464085d1f7d9'::uuid
      AND ii.location_id = '7140f7b9-e768-48fc-a5c3-174878032a00'::uuid
      AND ii.external_account_id = 'hikari-food'
      AND ii.external_branch_id = 'rice-box'
      AND ia.app_code = 'speed_arrow_portal'
      AND ia.status = 'active'
      AND m.merchant_org_id = 'cecf0e62-f365-4d2a-9f5a-1374ad0998f2'::uuid
      AND m.status = 'active'
      AND ml.status = 'active'
  ) THEN
    RAISE EXCEPTION 'rice_box_portal_installation_mismatch' USING errcode='55000';
  END IF;

  SELECT * INTO v_membership
  FROM public.organization_memberships
  WHERE organization_id = 'cecf0e62-f365-4d2a-9f5a-1374ad0998f2'::uuid
    AND user_id = p_user_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_membership.role <> 'merchant_admin'
       OR v_membership.status NOT IN ('active','invited') THEN
      RAISE EXCEPTION 'existing_membership_conflict' USING errcode='23514';
    END IF;
    UPDATE public.organization_memberships
    SET status = 'active'
    WHERE id = v_membership.id AND status = 'invited';
  ELSE
    INSERT INTO public.organization_memberships (
      organization_id, user_id, role, status
    ) VALUES (
      'cecf0e62-f365-4d2a-9f5a-1374ad0998f2'::uuid,
      p_user_id,
      'merchant_admin',
      'active'
    );
  END IF;

  PERFORM public.approve_integration_onboarding(
    'fc6a7a09-adb1-4080-a9da-464085d1f7d9'::uuid,
    'e2c9b8bd-63ea-4f33-8801-003897dd3ee3'::uuid
  );

  SELECT id INTO v_credential_id
  FROM public.integration_credentials
  WHERE installation_id = 'e2c9b8bd-63ea-4f33-8801-003897dd3ee3'::uuid
    AND status = 'active'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF v_credential_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.integration_credentials
      WHERE id = v_credential_id AND scopes @> v_required_scopes
    ) THEN
      RAISE EXCEPTION 'existing_credential_missing_required_scopes' USING errcode='55000';
    END IF;
  ELSE
    SELECT credential_id INTO v_credential_id
    FROM public.issue_integration_credential(
      'e2c9b8bd-63ea-4f33-8801-003897dd3ee3'::uuid,
      v_required_scopes
    );
  END IF;

  RETURN jsonb_build_object(
    'status', 'active',
    'merchant', 'Hikari Food',
    'location', 'Rice Box',
    'role', 'merchant_admin'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.provision_rice_box_portal_admin(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_rice_box_portal_admin(uuid) TO service_role;
