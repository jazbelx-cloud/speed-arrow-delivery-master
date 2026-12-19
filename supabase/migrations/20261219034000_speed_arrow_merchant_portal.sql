-- Register the standalone merchant portal as a first-class SPEED ARROW integration.
-- It shares the existing merchant, quote, delivery, dispatch and tracking infrastructure.
DO $$
DECLARE
  v_platform_org uuid;
BEGIN
  SELECT id INTO v_platform_org
  FROM public.organizations
  WHERE organization_type = 'platform'
    AND status = 'active'
    AND display_name = 'JAZBELX DELIVERY NETWORK'
  ORDER BY created_at
  LIMIT 1;

  IF v_platform_org IS NULL THEN
    RAISE EXCEPTION 'active_speed_arrow_platform_organization_not_found';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.integration_apps
    WHERE app_code = 'speed_arrow_portal'
  ) THEN
    INSERT INTO public.integration_apps (
      organization_id,
      app_code,
      display_name,
      description,
      status
    ) VALUES (
      v_platform_org,
      'speed_arrow_portal',
      'SPEED ARROW Merchant Portal',
      'Independent merchant portal hosted on OfertZone domain; dispatch and tracking powered by SPEED ARROW.',
      'active'
    );
  END IF;
END;
$$;
