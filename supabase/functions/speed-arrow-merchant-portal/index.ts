import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const AUTHORIZED_PORTAL_PHONE = "+526441883752";

const allowedOrigin = (origin: string | null) => {
  if (!origin) return "https://pedidos.ofertzone.com";
  if (origin === "https://pedidos.ofertzone.com") return origin;
  if (/^https:\/\/speed-arrow-pedidos(?:-[a-z0-9-]+)?-jazbelxlabs-1688\.vercel\.app$/.test(origin)) return origin;
  return "https://pedidos.ofertzone.com";
};

const json = (body: unknown, status = 200, origin: string | null = null) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Access-Control-Allow-Origin": allowedOrigin(origin),
      "Access-Control-Allow-Headers": "authorization, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });

const text = (value: unknown, max = 500) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";

const isUuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

type PortalContext = {
  merchant: { id: string; organization_id: string; merchant_org_id: string; trade_name: string };
  locations: any[];
  credentials: Map<string, { id: string; scopes: string[] }>;
};

async function getPortalContext(db: any, userId: string, requestedLocationId?: string): Promise<PortalContext> {
  const { data: memberships, error: membershipError } = await db
    .from("organization_memberships")
    .select("organization_id,role")
    .eq("user_id", userId)
    .eq("status", "active")
    .in("role", ["merchant_admin", "merchant_operator"]);

  if (membershipError) throw new Error("MERCHANT_MEMBERSHIP_LOOKUP_FAILED");
  const organizationIds = [...new Set((memberships || []).map((m: any) => m.organization_id).filter(Boolean))];
  if (!organizationIds.length) throw new Error("MERCHANT_ACCESS_REQUIRED");

  const { data: merchants, error: merchantError } = await db
    .from("merchants")
    .select("id,organization_id,merchant_org_id,trade_name,status")
    .in("merchant_org_id", organizationIds)
    .eq("status", "active");

  if (merchantError) throw new Error("MERCHANT_LOOKUP_FAILED");
  if (!merchants?.length) throw new Error("ACTIVE_MERCHANT_NOT_FOUND");
  if (merchants.length > 1) throw new Error("MERCHANT_SELECTION_REQUIRED");
  const merchant = merchants[0];

  const { data: locations, error: locationsError } = await db
    .from("merchant_locations")
    .select("id,name,address,latitude,longitude,contact_name,contact_phone,status")
    .eq("merchant_id", merchant.id)
    .eq("organization_id", merchant.organization_id)
    .eq("status", "active")
    .order("name", { ascending: true });

  if (locationsError) throw new Error("MERCHANT_LOCATIONS_LOOKUP_FAILED");
  if (!locations?.length) throw new Error("ACTIVE_BRANCH_NOT_FOUND");

  const { data: credentials, error: credentialsError } = await db
    .from("integration_credentials")
    .select("id,location_id,scopes,integration_app_id,installation_id,status")
    .eq("merchant_id", merchant.id)
    .eq("status", "active");

  if (credentialsError) throw new Error("MERCHANT_CREDENTIAL_LOOKUP_FAILED");

  const appIds = [...new Set((credentials || []).map((c: any) => c.integration_app_id).filter(Boolean))];
  const installationIds = [...new Set((credentials || []).map((c: any) => c.installation_id).filter(Boolean))];

  const [{ data: apps, error: appsError }, { data: installations, error: installationsError }] = await Promise.all([
    appIds.length
      ? db.from("integration_apps").select("id,app_code,status").in("id", appIds)
      : Promise.resolve({ data: [], error: null }),
    installationIds.length
      ? db.from("integration_installations").select("id,status").in("id", installationIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (appsError || installationsError) throw new Error("MERCHANT_INTEGRATION_LOOKUP_FAILED");
  const validAppIds = new Set((apps || []).filter((a: any) => a.app_code === "speed_arrow_portal" && a.status === "active").map((a: any) => a.id));
  const validInstallationIds = new Set((installations || []).filter((i: any) => i.status === "active").map((i: any) => i.id));
  const credentialMap = new Map<string, { id: string; scopes: string[] }>();

  for (const credential of credentials || []) {
    const scopes = Array.isArray(credential.scopes) ? credential.scopes : [];
    if (
      validAppIds.has(credential.integration_app_id) &&
      validInstallationIds.has(credential.installation_id) &&
      ["deliveries:quote", "deliveries:create", "deliveries:read"].every((scope) => scopes.includes(scope))
    ) {
      credentialMap.set(credential.location_id, { id: credential.id, scopes });
    }
  }

  const usableLocations = locations.filter((location: any) => credentialMap.has(location.id));
  if (!usableLocations.length) throw new Error("MERCHANT_PORTAL_NOT_PROVISIONED");
  if (requestedLocationId && !usableLocations.some((location: any) => location.id === requestedLocationId)) {
    throw new Error("BRANCH_ACCESS_DENIED");
  }

  return { merchant, locations: usableLocations, credentials: credentialMap };
}

function getCity(address: unknown): string {
  if (address && typeof address === "object" && !Array.isArray(address)) {
    const a = address as Record<string, unknown>;
    for (const key of ["city", "municipality", "city_name", "locality"]) {
      const value = text(a[key], 100);
      if (value) return value;
    }
  }
  return "Ciudad Obregón";
}

async function resolveDestination(address: string, pickupLat: number, pickupLng: number, mapboxToken: string) {
  const geocodeUrl = new URL(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(address)}.json`);
  geocodeUrl.searchParams.set("country", "mx");
  geocodeUrl.searchParams.set("language", "es");
  geocodeUrl.searchParams.set("limit", "1");
  geocodeUrl.searchParams.set("proximity", `${pickupLng},${pickupLat}`);
  geocodeUrl.searchParams.set("access_token", mapboxToken);

  const geocodeResponse = await fetch(geocodeUrl, { headers: { Accept: "application/json" } });
  const geocode = await geocodeResponse.json().catch(() => null);
  const feature = geocode?.features?.[0];
  const center = feature?.center;
  if (!geocodeResponse.ok || !Array.isArray(center) || center.length < 2) throw new Error("DESTINATION_NOT_FOUND");

  const destinationLng = Number(center[0]);
  const destinationLat = Number(center[1]);
  if (!Number.isFinite(destinationLat) || !Number.isFinite(destinationLng)) throw new Error("DESTINATION_COORDINATES_INVALID");

  const directionsUrl = new URL(
    `https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${pickupLng},${pickupLat};${destinationLng},${destinationLat}`,
  );
  directionsUrl.searchParams.set("alternatives", "false");
  directionsUrl.searchParams.set("overview", "false");
  directionsUrl.searchParams.set("steps", "false");
  directionsUrl.searchParams.set("access_token", mapboxToken);

  const directionsResponse = await fetch(directionsUrl, { headers: { Accept: "application/json" } });
  const directions = await directionsResponse.json().catch(() => null);
  const route = directions?.routes?.[0];
  const distanceMeters = Math.round(Number(route?.distance));
  const durationSeconds = Math.round(Number(route?.duration));
  if (!directionsResponse.ok || directions?.code !== "Ok" || !Number.isSafeInteger(distanceMeters) ||
      distanceMeters <= 0 || !Number.isSafeInteger(durationSeconds) || durationSeconds <= 0) {
    throw new Error("ROAD_ROUTE_UNAVAILABLE");
  }

  return {
    label: text(feature.place_name, 300) || address,
    latitude: destinationLat,
    longitude: destinationLng,
    distanceKm: distanceMeters / 1000,
    durationSeconds,
  };
}

async function dashboard(db: any, context: PortalContext, locationId: string) {
  const credential = context.credentials.get(locationId);
  if (!credential) throw new Error("BRANCH_ACCESS_DENIED");

  const { data: links, error: linksError } = await db
    .from("external_order_links")
    .select("delivery_order_id,source_order_id,created_at")
    .eq("credential_id", credential.id)
    .order("created_at", { ascending: false })
    .limit(100);

  if (linksError) throw new Error("ORDER_LINKS_LOOKUP_FAILED");
  const orderIds = [...new Set((links || []).map((link: any) => link.delivery_order_id).filter(Boolean))];
  if (!orderIds.length) return { merchant: context.merchant.trade_name, locations: context.locations, location_id: locationId, orders: [] };

  const { data: orders, error: ordersError } = await db
    .from("delivery_orders")
    .select("id,order_code,status,delivery_mode,service_type,delivery_address,recipient_name,cargo_description,source_order_snapshot,requested_at,created_at,updated_at,price_total_cents,price_currency,assigned_rider_id")
    .in("id", orderIds)
    .eq("merchant_id", context.merchant.id)
    .order("created_at", { ascending: false });

  if (ordersError) throw new Error("DELIVERY_ORDERS_LOOKUP_FAILED");
  const riderIds = [...new Set((orders || []).map((order: any) => order.assigned_rider_id).filter(Boolean))];

  const [{ data: riders, error: ridersError }, { data: events, error: eventsError }, { data: riderLocations, error: riderLocationsError }] = await Promise.all([
    riderIds.length
      ? db.from("riders").select("id,legal_name").in("id", riderIds).eq("organization_id", context.merchant.organization_id)
      : Promise.resolve({ data: [], error: null }),
    db.from("delivery_order_events")
      .select("order_id,event_type,from_status,to_status,occurred_at")
      .in("order_id", orderIds)
      .order("occurred_at", { ascending: false })
      .limit(400),
    riderIds.length
      ? db.from("rider_live_locations")
        .select("rider_id,latitude,longitude,accuracy_meters,captured_at,updated_at")
        .in("rider_id", riderIds)
        .eq("organization_id", context.merchant.organization_id)
        .gte("updated_at", new Date(Date.now() - 120_000).toISOString())
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (ridersError || eventsError || riderLocationsError) throw new Error("DELIVERY_TRACKING_LOOKUP_FAILED");
  const riderMap = new Map((riders || []).map((r: any) => [r.id, r.legal_name]));
  const locationMap = new Map((riderLocations || []).map((l: any) => [l.rider_id, l]));
  const eventMap = new Map<string, any[]>();

  for (const event of events || []) {
    const current = eventMap.get(event.order_id) || [];
    current.push({ type: event.event_type, from_status: event.from_status, to_status: event.to_status, occurred_at: event.occurred_at });
    eventMap.set(event.order_id, current);
  }

  return {
    merchant: context.merchant.trade_name,
    locations: context.locations,
    location_id: locationId,
    orders: (orders || []).map((order: any) => {
      const riderLocation = order.assigned_rider_id ? locationMap.get(order.assigned_rider_id) : null;
      return {
        ...order,
        rider_name: order.assigned_rider_id ? riderMap.get(order.assigned_rider_id) || "Repartidor asignado" : null,
        rider_location: riderLocation ? {
          latitude: riderLocation.latitude,
          longitude: riderLocation.longitude,
          accuracy_meters: riderLocation.accuracy_meters,
          captured_at: riderLocation.captured_at,
        } : null,
        events: eventMap.get(order.id) || [],
      };
    }),
  };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", {
    headers: {
      "Access-Control-Allow-Origin": allowedOrigin(origin),
      "Access-Control-Allow-Headers": "authorization, apikey, content-type",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    },
  });
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405, origin);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: "SERVICE_UNAVAILABLE" }, 503, origin);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid");
  } catch {
    return json({ error: "INVALID_JSON_OBJECT" }, 400, origin);
  }

  const action = text(body.action, 40);


  if (action === "request_access") {
    const businessName = text(body.business_name, 120).trim();
    const rawPhone = text(body.phone, 32);
    const digits = rawPhone.replace(/[^0-9]/g, "");
    const phone = rawPhone.startsWith("+") ? `+${digits}`
      : digits.startsWith("52") && digits.length === 12 ? `+${digits}`
      : `+52${digits}`;
    const address = text(body.address, 300).trim();
    const businessType = text(body.business_type, 20) || "otro";
    if (businessName.length < 2 || digits.length < 10 || digits.length > 15 ||
        address.length < 8 || !["restaurante", "tienda", "farmacia", "otro"].includes(businessType)) {
      return json({ error: "REQUEST_FIELDS_INVALID" }, 400, origin);
    }
    const db = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: existing, error: lookupError } = await db
      .from("merchant_access_requests")
      .select("id,status")
      .eq("phone", phone)
      .in("status", ["pending", "approved"])
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lookupError) return json({ error: "REQUEST_LOOKUP_FAILED" }, 503, origin);
    if (existing?.status === "pending") return json({ error: "REQUEST_ALREADY_PENDING" }, 409, origin);
    if (existing?.status === "approved") return json({ error: "REQUEST_ALREADY_APPROVED" }, 409, origin);
    const { error: insertError } = await db.from("merchant_access_requests").insert({
      business_name: businessName,
      phone,
      address,
      business_type: businessType,
    });
    if (insertError) return json({ error: "REQUEST_SAVE_FAILED" }, 503, origin);
    return json({ message: "Solicitud recibida. SPEED ARROW revisará tus datos y se pondrá en contacto contigo." }, 201, origin);
  }

  if (action === "request_activation_code") {
    const db = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: installation, error: installationError } = await db
      .from("integration_installations")
      .select("status")
      .eq("id", "e2c9b8bd-63ea-4f33-8801-003897dd3ee3")
      .maybeSingle();
    if (installationError || !installation) return json({ error: "ACTIVATION_UNAVAILABLE" }, 503, origin);
    if (installation.status === "active") return json({ error: "ALREADY_ACTIVATED" }, 409, origin);

    const { data: smsAllowed, error: rateLimitError } = await db.rpc("consume_rice_box_activation_sms_limit");
    if (rateLimitError) return json({ error: "ACTIVATION_UNAVAILABLE" }, 503, origin);
    if (!smsAllowed) return json({ error: "ACTIVATION_RATE_LIMITED" }, 429, origin);

    const otpResponse = await fetch(`${supabaseUrl}/auth/v1/otp`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: AUTHORIZED_PORTAL_PHONE,
        create_user: true,
        channel: "sms",
      }),
    });
    if (!otpResponse.ok) {
      await otpResponse.text().catch(() => "");
      return json({ error: "OTP_DELIVERY_UNAVAILABLE" }, 503, origin);
    }
    return json({ message: "Si el proveedor SMS está disponible, recibirás un código en el teléfono autorizado." }, 202, origin);
  }

  if (action === "complete_activation") {
    const otp = text(body.otp, 12);
    const pin = text(body.pin, 12);
    if (!/^\d{6,8}$/.test(otp) || !/^\d{8,12}$/.test(pin)) {
      return json({ error: "ACTIVATION_FIELDS_INVALID" }, 400, origin);
    }

    const verifyResponse = await fetch(`${supabaseUrl}/auth/v1/verify`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        phone: AUTHORIZED_PORTAL_PHONE,
        token: otp,
        type: "sms",
      }),
    });
    const verified = await verifyResponse.json().catch(() => null);
    if (!verifyResponse.ok || !verified?.access_token || !verified?.refresh_token || !verified?.user?.id) {
      return json({ error: "OTP_INVALID_OR_EXPIRED" }, 401, origin);
    }
    if (verified.user.phone !== AUTHORIZED_PORTAL_PHONE) {
      return json({ error: "AUTHORIZED_PHONE_MISMATCH" }, 403, origin);
    }

    const db = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authUser, error: authUserError } = await db.auth.admin.getUserById(verified.user.id);
    if (authUserError || authUser.user?.phone !== AUTHORIZED_PORTAL_PHONE || !authUser.user.phone_confirmed_at) {
      return json({ error: "PHONE_VERIFICATION_REQUIRED" }, 403, origin);
    }

    const { error: passwordError } = await db.auth.admin.updateUserById(verified.user.id, {
      password: pin,
    });
    if (passwordError) {
      return json({ error: "PIN_SETUP_FAILED" }, 503, origin);
    }

    const { error: provisioningError } = await db.rpc("provision_rice_box_portal_admin", {
      p_user_id: verified.user.id,
    });
    if (provisioningError) {
      return json({ error: "PORTAL_PROVISIONING_FAILED" }, 409, origin);
    }

    return json({
      access_token: verified.access_token,
      refresh_token: verified.refresh_token,
      expires_in: verified.expires_in,
      token_type: verified.token_type,
      user: { id: verified.user.id, phone: verified.user.phone },
      activation: { status: "active", merchant: "Hikari Food", location: "Rice Box" },
    }, 200, origin);
  }

  if (action === "refresh") {
    const refreshToken = text(body.refresh_token, 4096);
    if (refreshToken.length < 20) return json({ error: "INVALID_SESSION" }, 401, origin);
    const refreshResponse = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });
    const refreshData = await refreshResponse.json().catch(() => null);
    if (!refreshResponse.ok || !refreshData?.access_token || !refreshData?.refresh_token) {
      return json({ error: "INVALID_SESSION" }, 401, origin);
    }
    return json({
      access_token: refreshData.access_token,
      refresh_token: refreshData.refresh_token,
      expires_in: refreshData.expires_in,
      token_type: refreshData.token_type,
      user: { id: refreshData.user?.id, phone: refreshData.user?.phone },
    }, 200, origin);
  }

  if (action === "login") {
    const rawPhone = text(body.phone, 32);
    const pin = text(body.pin, 128);
    const digits = rawPhone.replace(/[^0-9]/g, "");
    const phone = rawPhone.startsWith("+") ? `+${digits}` : digits.startsWith("52") && digits.length === 12 ? `+${digits}` : `+52${digits}`;
    if (digits.length < 10 || digits.length > 15 || !/^\d{8,12}$/.test(pin)) {
      return json({ error: "INVALID_LOGIN" }, 401, origin);
    }

    const loginResponse = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, password: pin }),
    });
    const loginData = await loginResponse.json().catch(() => null);
    if (!loginResponse.ok || !loginData?.access_token || !loginData?.user?.id) {
      return json({ error: "INVALID_LOGIN" }, 401, origin);
    }
    return json({
      access_token: loginData.access_token,
      refresh_token: loginData.refresh_token,
      expires_in: loginData.expires_in,
      token_type: loginData.token_type,
      user: { id: loginData.user.id, phone: loginData.user.phone },
    }, 200, origin);
  }

  const authorization = req.headers.get("Authorization") || "";
  if (!authorization.startsWith("Bearer ")) return json({ error: "AUTH_REQUIRED" }, 401, origin);

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await userClient.auth.getUser();
  if (authError || !authData.user) return json({ error: "INVALID_SESSION" }, 401, origin);

  const db = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const action = text(body.action, 40);
    const requestedLocationId = text(body.location_id, 80) || undefined;
    const context = await getPortalContext(db, authData.user.id, requestedLocationId);
    const selectedLocationId = requestedLocationId || context.locations[0].id;
    const location = context.locations.find((item: any) => item.id === selectedLocationId);
    if (!location) return json({ error: "BRANCH_ACCESS_DENIED" }, 403, origin);

    if (action === "dashboard") {
      return json(await dashboard(db, context, selectedLocationId), 200, origin);
    }

    if (action === "quote") {
      const destinationAddress = text(body.destination_address, 300);
      if (destinationAddress.length < 8) return json({ error: "DESTINATION_ADDRESS_REQUIRED" }, 400, origin);
      const pickupLat = Number(location.latitude);
      const pickupLng = Number(location.longitude);
      if (!Number.isFinite(pickupLat) || !Number.isFinite(pickupLng)) return json({ error: "BRANCH_COORDINATES_REQUIRED" }, 422, origin);

      const { data: token, error: tokenError } = await db.rpc("get_speed_arrow_mapbox_token");
      if (tokenError || !token) return json({ error: "ROUTE_PROVIDER_NOT_CONFIGURED" }, 503, origin);

      const destination = await resolveDestination(destinationAddress, pickupLat, pickupLng, token);
      if (destination.distanceKm > 15) return json({ error: "DISTANCE_EXCEEDS_SERVICE_LIMIT", distance_km: destination.distanceKm }, 422, origin);

      const credential = context.credentials.get(selectedLocationId)!;
      const quoteInput = {
        distance_km: destination.distanceKm,
        weight_kg: 0,
        volume_m3: 0,
        extra_stops: 0,
        waiting_minutes: 0,
        urgency: "normal",
        scheduled: false,
        special_services: [],
        destination_address: destination.label,
        destination_latitude: destination.latitude,
        destination_longitude: destination.longitude,
        route_duration_seconds: destination.durationSeconds,
      };

      const { data: quote, error: quoteError } = await db.rpc("create_integration_delivery_quote", {
        p_credential_id: credential.id,
        p_input: quoteInput,
        p_service_type: "standard",
        p_delivery_mode: "individual",
        p_vehicle_type: null,
        p_city: getCity(location.address),
        p_valid_minutes: 15,
      });
      if (quoteError || !quote) {
        return json({ error: quoteError?.message || "QUOTE_CREATION_FAILED", code: quoteError?.code || null }, 400, origin);
      }

      return json({
        quote_id: quote.id,
        amount_cents: quote.total_cents,
        currency: quote.currency,
        distance_km: destination.distanceKm,
        estimated_minutes: Math.ceil(destination.durationSeconds / 60),
        destination_address: destination.label,
        expires_at: quote.expires_at,
        breakdown: quote.breakdown,
      }, 201, origin);
    }

    if (action === "create_order") {
      const quoteId = text(body.quote_id, 80);
      const sourceOrderId = text(body.source_order_id, 160);
      const recipientName = text(body.recipient_name, 120);
      const recipientPhone = text(body.recipient_phone, 40);
      const cargoDescription = text(body.cargo_description, 300);
      const paymentMethod = text(body.payment_method, 40) || "pay_at_business";
      const businessPaymentAmountCents = body.business_payment_amount_cents == null ? null : Number(body.business_payment_amount_cents);
      const deliveryNotes = text(body.delivery_notes, 500).trim();
      if (!isUuid(quoteId) || !sourceOrderId || !recipientName || !recipientPhone || !["pay_at_business", "card_delivery_fee"].includes(paymentMethod) || deliveryNotes.length > 500 || (paymentMethod === "pay_at_business" && (!Number.isSafeInteger(businessPaymentAmountCents) || businessPaymentAmountCents <= 0 || businessPaymentAmountCents > 99999999)) || (paymentMethod === "card_delivery_fee" && businessPaymentAmountCents != null)) {
        return json({ error: "ORDER_FIELDS_REQUIRED" }, 400, origin);
      }

      const { data: quote, error: quoteLookupError } = await db
        .from("delivery_quotes")
        .select("id,merchant_id,input,status,expires_at")
        .eq("id", quoteId)
        .eq("merchant_id", context.merchant.id)
        .maybeSingle();

      if (quoteLookupError || !quote) return json({ error: "QUOTE_NOT_FOUND" }, 404, origin);
      if (quote.status !== "quoted" || new Date(quote.expires_at).getTime() <= Date.now()) {
        return json({ error: "QUOTE_EXPIRED_OR_ALREADY_USED" }, 409, origin);
      }

      const input = quote.input || {};
      const destinationAddress = text(input.destination_address, 300);
      const deliveryAddress = {
        label: destinationAddress,
        formatted_address: destinationAddress,
        latitude: Number(input.destination_latitude),
        longitude: Number(input.destination_longitude),
      };
      if (!deliveryAddress.label || !Number.isFinite(deliveryAddress.latitude) || !Number.isFinite(deliveryAddress.longitude)) {
        return json({ error: "QUOTE_DESTINATION_INVALID" }, 422, origin);
      }

      const credential = context.credentials.get(selectedLocationId)!;
      const { data: order, error: orderError } = await db.rpc("create_integration_delivery_order", {
        p_credential_id: credential.id,
        p_quote_id: quoteId,
        p_source_order_id: sourceOrderId,
        p_order: {
          source_vertical: "delivery",
          delivery_address: deliveryAddress,
          recipient_name: recipientName,
          recipient_phone: recipientPhone,
          cargo_description: cargoDescription || "Paquete",
          fragile: false,
          payment_method: paymentMethod,
          payment_scope: "delivery_fee_only",
          business_payment_amount_cents: paymentMethod === "pay_at_business" ? businessPaymentAmountCents : null,
          delivery_notes: deliveryNotes,
        },
      });

      if (orderError || !order) {
        const status = orderError?.code === "23505" ? 409 : orderError?.code === "42501" ? 403 : 400;
        return json({ error: orderError?.message || "ORDER_CREATION_FAILED", code: orderError?.code || null }, status, origin);
      }

      return json({
        delivery_id: order.id,
        order_code: order.order_code,
        status: order.status,
        amount_cents: order.price_total_cents,
        currency: order.price_currency,
        created_at: order.created_at,
      }, 201, origin);
    }

    return json({ error: "UNSUPPORTED_ACTION" }, 400, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "OPERATION_FAILED";
    const status = message === "MERCHANT_ACCESS_REQUIRED" ? 403
      : message === "MERCHANT_PORTAL_NOT_PROVISIONED" ? 409
      : message === "MERCHANT_SELECTION_REQUIRED" ? 409
      : message === "DESTINATION_NOT_FOUND" ? 422
      : message === "ROAD_ROUTE_UNAVAILABLE" ? 502
      : 400;
    return json({ error: message }, status, origin);
  }
});
