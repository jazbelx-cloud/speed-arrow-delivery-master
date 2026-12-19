CREATE TABLE IF NOT EXISTS public.portal_activation_rate_limits (
  phone text PRIMARY KEY CHECK (phone = '+526441883752'),
  window_started_at timestamptz NOT NULL,
  last_requested_at timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count BETWEEN 1 AND 5)
);

ALTER TABLE public.portal_activation_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.portal_activation_rate_limits FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.consume_rice_box_activation_sms_limit()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_allowed boolean := false;
BEGIN
  IF coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  ) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service_role_required' USING errcode='42501';
  END IF;

  INSERT INTO public.portal_activation_rate_limits AS limits (
    phone, window_started_at, last_requested_at, request_count
  )
  VALUES ('+526441883752', now(), now(), 1)
  ON CONFLICT (phone) DO UPDATE
  SET
    window_started_at = CASE
      WHEN limits.window_started_at <= now() - interval '24 hours' THEN now()
      ELSE limits.window_started_at
    END,
    request_count = CASE
      WHEN limits.window_started_at <= now() - interval '24 hours' THEN 1
      ELSE limits.request_count + 1
    END,
    last_requested_at = now()
  WHERE limits.last_requested_at <= now() - interval '60 seconds'
    AND (
      limits.window_started_at <= now() - interval '24 hours'
      OR limits.request_count < 5
    )
  RETURNING true INTO v_allowed;

  RETURN coalesce(v_allowed, false);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_rice_box_activation_sms_limit() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rice_box_activation_sms_limit() TO service_role;
