const API_VERSION = "jazbelx.delivery.supabase-adapter.v1";

export function normalizeSupabaseConfig(input) {
  const url = String(input?.url || "").trim().replace(/\/$/, "");
  const anonKey = String(input?.anonKey || "").trim();
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error("La URL del proyecto Supabase no es válida."); }
  if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") throw new Error("Supabase debe usar HTTPS fuera de localhost.");
  if (!/^[A-Za-z0-9._-]{20,}$/.test(anonKey)) throw new Error("La clave anon/public no parece válida.");
  if (/service_role|secret/i.test(anonKey)) throw new Error("No introduzcas una clave service_role o secreta en el navegador.");
  return { url, anonKey, adapterVersion: API_VERSION };
}

export function createDeliverySupabaseAdapter({ config, accessToken, fetchImpl = fetch }) {
  const safe = normalizeSupabaseConfig(config);
  const token = String(accessToken || "").trim();
  if (!token || token.length < 30) throw new Error("Falta un token de sesión válido. El token no se guardará en el dispositivo.");
  async function request(path, options = {}) {
    const response = await fetchImpl(`${safe.url}${path}`, {
      ...options,
      headers: {
        apikey: safe.anonKey,
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
    const raw = await response.text();
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = { message: raw.slice(0, 300) }; }
    if (!response.ok) {
      const message = body?.msg || body?.message || body?.error_description || body?.error || `HTTP ${response.status}`;
      throw new Error(`${message} (${response.status})`);
    }
    return body;
  }
  return {
    async signUpRiderAccount({ email, password, legalName, phone, vehicleType, registrationNumber = null, make = null, model = null, modelYear = null, bankName = null, accountHolder = null, clabe = null, profilePhoto = null, referralCode = null, emailRedirectTo = null }) {
      const signupUrl = new URL(`${safe.url}/auth/v1/signup`);
      if (emailRedirectTo) signupUrl.searchParams.set("redirect_to", emailRedirectTo);
      const response = await fetchImpl(signupUrl.toString(), {
        method: "POST",
        headers: { apikey: safe.anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, data: { display_name: legalName, phone, rider_registration: true, vehicle_type: vehicleType, registration_number: registrationNumber || null, make: make || null, model: model || null, model_year: modelYear ? Number(modelYear) : null, referral_code: String(referralCode || "").trim().toUpperCase() || null } }),
      });
      const raw = await response.text();
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = { message: raw.slice(0, 300) }; }
      if (!response.ok) throw new Error(body?.msg || body?.message || body?.error_description || body?.error || `Registro de cuenta HTTP ${response.status}`);
      const token = body?.session?.access_token || body?.access_token;
      if (!token) return { confirmationRequired: true, userId: body?.user?.id || null };
      const authed = createDeliverySupabaseAdapter({ config: safe, accessToken: token, fetchImpl });
      const registration = await authed.registerRider({ legalName, phone, vehicleType, registrationNumber, make, model, modelYear, bankName, accountHolder, clabe, profilePhoto });
      return { confirmationRequired: false, accessToken: token, refreshToken: body?.session?.refresh_token || body?.refresh_token || null, expiresAt: body?.session?.expires_at || body?.expires_at || (body?.session?.expires_in ? Math.floor(Date.now()/1000)+Number(body.session.expires_in) : null), user: body.user, registration };
    },
    async signInAndRegister({ email, password, legalName, phone, vehicleType, registrationNumber = null, make = null, model = null, modelYear = null, bankName = null, accountHolder = null, clabe = null, profilePhoto = null }) {
      const response = await fetchImpl(`${safe.url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: safe.anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const raw = await response.text();
      let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = { message: raw.slice(0, 300) }; }
      if (!response.ok) throw new Error(body?.msg || body?.message || body?.error_description || body?.error || `Inicio de sesión HTTP ${response.status}`);
      const token = body?.access_token;
      if (!token) throw new Error("Supabase no devolvió una sesión activa.");
      const authed = createDeliverySupabaseAdapter({ config: safe, accessToken: token, fetchImpl });
      const registration = await authed.registerRider({ legalName, phone, vehicleType, registrationNumber, make, model, modelYear, bankName, accountHolder, clabe, profilePhoto });
      return { accessToken: token, refreshToken: body.refresh_token || null, expiresAt: body.expires_at || (body.expires_in ? Math.floor(Date.now()/1000)+Number(body.expires_in) : null), user: body.user, registration };
    },
    async registerRider(input) {
      const registration = await request("/rest/v1/rpc/register_speed_arrow_rider", {
        method: "POST",
        body: JSON.stringify({
          p_legal_name: input.legalName,
          p_phone: input.phone,
          p_vehicle_type: input.vehicleType,
          p_registration_number: input.registrationNumber || null,
          p_make: input.make || null,
          p_model: input.model || null,
          p_model_year: input.modelYear ? Number(input.modelYear) : null,
        }),
      });
      if (input.bankName || input.accountHolder || input.clabe || input.profilePhoto) {
        await this.saveRiderPrivateDetails({bankName:input.bankName,accountHolder:input.accountHolder,clabe:input.clabe,profilePhoto:input.profilePhoto});
      }
      return registration;
    },
    async updateMyRiderProfile({legalName,phone,vehicleType,registrationNumber=null,make=null,model=null,modelYear=null}) {
      if(String(legalName||"").trim().length<3) throw new Error("El nombre debe contener al menos 3 caracteres.");
      if(String(phone||"").replace(/\D/g,"").length<10) throw new Error("Captura un teléfono válido de al menos 10 dígitos.");
      if(!["bicycle","motorcycle","car"].includes(vehicleType)) throw new Error("Tipo de vehículo no válido.");
      return request("/rest/v1/rpc/update_my_speed_arrow_rider_profile",{method:"POST",body:JSON.stringify({p_legal_name:legalName,p_phone:phone,p_vehicle_type:vehicleType,p_registration_number:registrationNumber,p_make:make,p_model:model,p_model_year:modelYear?Number(modelYear):null})});
    },
    async createRiderProfilePhotoUrl(path, userId) {
      const cleanPath=String(path||"").replace(/^\/+/, "");
      const owner=String(userId||"").trim();
      if(!cleanPath) return null;
      if(!owner || !cleanPath.startsWith(owner+"/") || cleanPath.includes("..")) throw new Error("La ruta de la fotografía no pertenece a esta cuenta.");
      const encodedPath=cleanPath.split("/").map(encodeURIComponent).join("/");
      const result=await request("/storage/v1/object/sign/speed-arrow-rider-photos/"+encodedPath,{method:"POST",body:JSON.stringify({expiresIn:3600})});
      const signed=result?.signedURL||result?.signedUrl||result?.signed_url;
      if(!signed) throw new Error("Supabase no devolvió la URL firmada de la fotografía.");
      return /^https?:\/\//i.test(signed)?signed:(safe.url+(signed.startsWith("/")?signed:"/"+signed));
    },
    async saveRiderPrivateDetails({bankName,accountHolder,clabe,profilePhoto=null}) {
      const bankStarted=!!(String(bankName||"").trim()||String(accountHolder||"").trim()||String(clabe||"").trim());
      const normalizedClabe=String(clabe||"").replace(/\D/g,"");
      if(bankStarted&&(!String(bankName||"").trim()||!String(accountHolder||"").trim()||!/^\d{18}$/.test(normalizedClabe))) throw new Error("Completa banco, titular y CLABE de 18 dígitos.");
      if(!bankStarted&&!profilePhoto) throw new Error("No hay datos bancarios ni fotografía para guardar.");
      const user=await this.verifySession();
      let photoPath=null;
      if(profilePhoto&&profilePhoto.size){
        if(!["image/jpeg","image/png","image/webp"].includes(profilePhoto.type)) throw new Error("La foto debe ser JPG, PNG o WEBP.");
        if(profilePhoto.size>5*1024*1024) throw new Error("La foto no puede superar 5 MB.");
        const ext=profilePhoto.type==="image/jpeg"?"jpg":profilePhoto.type==="image/png"?"png":"webp";
        photoPath=user.userId+"/profile-"+Date.now()+"."+ext;
        const upload=await fetchImpl(`${safe.url}/storage/v1/object/speed-arrow-rider-photos/${photoPath}`,{
          method:"POST",headers:{apikey:safe.anonKey,Authorization:`Bearer ${token}`,"Content-Type":profilePhoto.type,"x-upsert":"true"},body:profilePhoto
        });
        if(!upload.ok){const msg=await upload.text();throw new Error("No se pudo guardar la foto: "+msg.slice(0,220))}
      }
      if(bankStarted) return request("/rest/v1/rpc/save_speed_arrow_rider_private_details",{method:"POST",body:JSON.stringify({p_bank_name:bankName,p_account_holder:accountHolder,p_clabe:normalizedClabe,p_profile_photo_path:photoPath})});
      return request("/rest/v1/rpc/save_speed_arrow_rider_profile_photo",{method:"POST",body:JSON.stringify({p_profile_photo_path:photoPath})});
    },
    async validateRiderReferralCode(code) {
      const clean=String(code||"").trim().toUpperCase();
      if(!/^[A-Z0-9]{4,24}$/.test(clean)) throw new Error("El código de referido debe tener entre 4 y 24 caracteres alfanuméricos.");
      const response=await fetchImpl(`${safe.url}/rest/v1/rpc/validate_rider_referral_code`,{method:"POST",headers:{apikey:safe.anonKey,"Content-Type":"application/json"},body:JSON.stringify({p_code:clean})});
      const result=await response.json().catch(()=>({}));
      if(!response.ok||result?.valid!==true)throw new Error("El código de referido no existe o está inactivo. Verifícalo antes de crear tu cuenta.");
      return result;
    },
    async getMyRiderReferralDashboard() {
      return request("/rest/v1/rpc/my_rider_referral_dashboard", { method: "POST", body: "{}" });
    },
    async applyMyRiderReferral(code) {
      const clean=String(code||"").trim().toUpperCase();
      if(!/^[A-Z0-9]{4,24}$/.test(clean)) throw new Error("El código de referido no tiene un formato válido.");
      return request("/rest/v1/rpc/apply_my_rider_referral", { method:"POST", body:JSON.stringify({p_code:clean}) });
    },
    async adminListRiderReferrals() {
      return request("/rest/v1/rpc/admin_list_rider_referrals", { method:"POST", body:"{}" });
    },
    async adminListRiderSupportTickets(status="all") {
      return request("/rest/v1/rpc/admin_list_rider_support_tickets",{method:"POST",body:JSON.stringify({p_status:status})});
    },
    async adminUpdateRiderSupportTicket({ticketId,status,priority=null,message=null}) {
      return request("/rest/v1/rpc/admin_update_rider_support_ticket",{method:"POST",body:JSON.stringify({p_ticket_id:ticketId,p_status:status,p_priority:priority,p_message:message})});
    },
    async adminRiderSettlementPreview() {
      return request("/rest/v1/rpc/admin_rider_settlement_preview", { method:"POST", body:"{}" });
    },
    async adminRiderCompensationQueue() {
      return request("/rest/v1/rpc/admin_rider_compensation_queue", { method:"POST", body:"{}" });
    },
    async adminReviewRiderCompensation(accrualId,decision,notes=null) {
      return request("/rest/v1/rpc/admin_review_rider_compensation", { method:"POST", body:JSON.stringify({p_accrual_id:accrualId,p_decision:decision,p_notes:notes}) });
    },
    async adminRecordRiderCompensationSettlement(riderId,accrualIds,paymentMethod,paymentReference,notes=null) {
      return request("/rest/v1/rpc/admin_record_rider_compensation_settlement", { method:"POST", body:JSON.stringify({p_rider_id:riderId,p_accrual_ids:accrualIds,p_payment_method:paymentMethod,p_payment_reference:paymentReference,p_notes:notes}) });
    },
    async adminListRiderReferralEvents(referralId=null) {
      return request("/rest/v1/rpc/admin_list_rider_referral_events", { method:"POST", body:JSON.stringify({p_referral_id:referralId}) });
    },
    async adminReviewRiderReferral(referralId,decision,notes=null) {
      return request("/rest/v1/rpc/admin_review_rider_referral", { method:"POST", body:JSON.stringify({p_referral_id:referralId,p_decision:decision,p_notes:notes}) });
    },
    async adminPayRiderReferral(referralId,paymentReference=null) {
      return request("/rest/v1/rpc/admin_pay_rider_referral", { method:"POST", body:JSON.stringify({p_referral_id:referralId,p_payment_reference:paymentReference}) });
    },
    async signIn({ email, password }) {
      const response = await fetchImpl(`${safe.url}/auth/v1/token?grant_type=password`, {
        method: "POST", headers: { apikey: safe.anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const raw = await response.text(); let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = { message: raw.slice(0, 300) }; }
      if (!response.ok) throw new Error(body?.msg || body?.message || body?.error_description || body?.error || `Inicio de sesión HTTP ${response.status}`);
      if (!body?.access_token) throw new Error("Supabase no devolvió un token de sesión.");
      return { accessToken: body.access_token, refreshToken: body.refresh_token || null, expiresAt: body.expires_at || (body.expires_in ? Math.floor(Date.now()/1000)+Number(body.expires_in) : null), user: body.user || null };
    },
    async refreshSession(refreshToken) {
      const response = await fetchImpl(`${safe.url}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { apikey: safe.anonKey, "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: String(refreshToken || "") }),
      });
      const raw = await response.text(); let body = null;
      try { body = raw ? JSON.parse(raw) : null; } catch { body = { message: raw.slice(0, 300) }; }
      if (!response.ok || !body?.access_token || !body?.refresh_token) throw new Error(body?.msg || body?.message || body?.error_description || "No se pudo renovar la sesión de Supabase.");
      return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt: body.expires_at || (body.expires_in ? Math.floor(Date.now()/1000)+Number(body.expires_in) : null), user: body.user || null };
    },
    async listRiderApplications(status = "all") {
      if (!["all","applicant","under_review","approved","rejected","suspended"].includes(status)) throw new Error("Filtro de solicitudes no válido.");
      return request("/rest/v1/rpc/admin_list_rider_applications", { method: "POST", body: JSON.stringify({ p_status: status }) });
    },
    async reviewRiderApplication({ riderId, decision, reason = null }) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(riderId || ""))) throw new Error("ID de solicitud no válido.");
      if (!["approve","reject"].includes(decision)) throw new Error("Decisión no válida.");
      if (decision === "reject" && !String(reason || "").trim()) throw new Error("El motivo del rechazo es obligatorio.");
      return request("/rest/v1/rpc/admin_review_rider_application", { method: "POST", body: JSON.stringify({ p_rider_id: riderId, p_decision: decision, p_reason: reason }) });
    },
    async loadOperationalSnapshot() {
      // Lecturas directas protegidas por RLS; las ofertas se consultan mediante
      // Edge Function porque delivery_assignment_offers no expone SELECT al navegador.
      const paths = {
        riders: "/rest/v1/riders?select=id,user_id,legal_name,phone,onboarding_status,availability_status,created_at,updated_at,profile_photo_path&order=created_at.desc&limit=200",
        vehicles: "/rest/v1/vehicles?select=id,rider_id,vehicle_type,registration_number,make,model,model_year,max_payload_kg,status,route_enabled,created_at&order=created_at.desc&limit=200",
        orders: "/rest/v1/delivery_orders?select=id,order_code,status,delivery_mode,service_type,recipient_name,recipient_phone,pickup_address,delivery_address,assigned_rider_id,assigned_vehicle_id,scheduled_at,requested_at,price_total_cents,price_currency,updated_at,created_at,merchant_id&order=requested_at.desc&limit=200",
        routes: "/rest/v1/delivery_routes?select=id,route_code,status,rider_id,total_orders,updated_at&order=created_at.desc&limit=100",
        merchants: "/rest/v1/merchants?select=id,legal_name,trade_name,status,created_at,merchant_org_id&order=created_at.desc&limit=200",
        merchantLocations: "/rest/v1/merchant_locations?select=id,merchant_id,name,status,address,latitude,longitude,created_at&order=created_at.desc&limit=300",
      };
      const results = await Promise.all(Object.entries(paths).map(async ([key,path]) => {
        try { return [key, await request(path), null]; }
        catch (error) { return [key, [], String(error?.message || error)]; }
      }));
      const snapshot = Object.fromEntries(results.map(([key,data]) => [key,data]));
      snapshot.unavailable = Object.fromEntries(results.filter(([,data,error]) => error).map(([key,,error]) => [key,error]));
      try {
        const offerData = await request("/functions/v1/delivery-assignment-offer", {
          method: "POST", body: JSON.stringify({ action: "admin_overview" })
        });
        snapshot.offers = Array.isArray(offerData?.offers) ? offerData.offers : [];
      } catch (error) {
        snapshot.offers = [];
        snapshot.unavailable.offers = String(error?.message || error);
      }
      snapshot.fetchedAt = new Date().toISOString();
      return snapshot;
    },
    async manageMerchant(payload) { return request("/functions/v1/admin-merchant-management", { method:"POST", body:JSON.stringify(payload) }); },
    async loadMerchantIntegrations() {
      return request("/rest/v1/rpc/admin_list_merchant_integrations", { method: "POST", body: "{}" });
    },
    async startDeliveryDispatch({orderId,ttlSeconds=45}) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(orderId||""))) throw new Error("ID de pedido no válido.");
      const ttl=Math.max(15,Math.min(Number(ttlSeconds)||45,180));
      return request("/rest/v1/rpc/start_delivery_dispatch",{method:"POST",body:JSON.stringify({p_order_id:orderId,p_ttl_seconds:ttl})});
    },
    async setRiderOperationalStatus({riderId,action,reason=null}) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(riderId||""))) throw new Error("ID de repartidor no válido.");
      if (!["suspend","reactivate"].includes(action)) throw new Error("Acción administrativa no válida.");
      if (action==="suspend" && !String(reason||"").trim()) throw new Error("El motivo de suspensión es obligatorio.");
      return request("/rest/v1/rpc/admin_set_rider_operational_status",{method:"POST",body:JSON.stringify({p_rider_id:riderId,p_action:action,p_reason:reason})});
    },
    async verifySession() {
      const user = await request("/auth/v1/user");
      if (!user?.id) throw new Error("Supabase no devolvió un usuario autenticado.");
      return { userId: user.id, email: user.email || null, userMetadata: user.user_metadata || {} };
    },
    async ingestEvents(batch) {
      if (batch?.schema !== "jazbelx.delivery.sync-batch.v1" || !Array.isArray(batch.events) || !batch.events.length || batch.events.length > 100) {
        throw new Error("El lote de sincronización no cumple el contrato permitido (1–100 eventos).");
      }
      return request("/functions/v1/delivery-sync-ingest", { method: "POST", body: JSON.stringify(batch) });
    },
    async queueCandidates({ orderId, candidates }) {
      if (!orderId || typeof orderId !== "string" || !Array.isArray(candidates) || candidates.length < 1 || candidates.length > 20) {
        throw new Error("La cola remota requiere un pedido y entre 1 y 20 candidatos.");
      }
      return request("/functions/v1/delivery-offer-queue", { method: "POST", body: JSON.stringify({ orderId, candidates }) });
    },
    async createOffer({ offerId, orderId, riderId, ttlSeconds = 45 }) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(offerId || ""))) {
        throw new Error("La oferta requiere un UUID válido.");
      }
      if (!orderId || !riderId) throw new Error("Faltan el pedido o el repartidor de la oferta.");
      return request("/functions/v1/delivery-assignment-offer", { method: "POST", body: JSON.stringify({ action: "create", offerId, orderId, riderId, ttlSeconds }) });
    },
    async setRiderAvailability(status) {
      if (!["available", "offline"].includes(status)) throw new Error("Disponibilidad no válida.");
      return request("/functions/v1/delivery-assignment-offer", {
        method: "POST", body: JSON.stringify({ action: "availability", status }),
      });
    },
    async listMyPendingOffers() {
      return request("/functions/v1/delivery-assignment-offer", { method: "POST", body: JSON.stringify({ action: "inbox" }) });
    },
    async confirmPickupPayment(orderId) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(orderId || ""))) throw new Error("ID de entrega no válido.");
      return request("/functions/v1/delivery-assignment-offer", { method:"POST", body:JSON.stringify({action:"confirm_pickup_payment",orderId}) });
    },
    async advanceMyDeliveryStatus(orderId, nextStatus, collection = null) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(orderId || ""))) throw new Error("ID de entrega no válido.");
      if (!["accepted","at_pickup","picked_up","in_transit","at_delivery","delivered"].includes(nextStatus)) throw new Error("Estado de entrega no válido.");
      return request("/functions/v1/delivery-assignment-offer", { method:"POST", body:JSON.stringify({action:"advance_status",orderId,nextStatus,collection}) });
    },
    async monitorOrderOffers(orderId) {
      if (!orderId || typeof orderId !== "string" || orderId.length > 120) throw new Error("ID de pedido remoto no válido.");
      return request("/functions/v1/delivery-assignment-offer", { method: "POST", body: JSON.stringify({ action: "monitor", orderId }) });
    },
    async respondToOffer({ offerId, response, reason = "" }) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(offerId || ""))) throw new Error("UUID de oferta no válido.");
      if (!["accept", "reject"].includes(response)) throw new Error("La respuesta debe ser accept o reject.");
      return request("/functions/v1/delivery-assignment-offer", { method: "POST", body: JSON.stringify({ action: response, offerId, reason: String(reason).slice(0, 500) }) });
    },
    async createRiderSupportTicket({category,subject,description,deliveryOrderId=null}) {
      return request("/rest/v1/rpc/rider_create_support_ticket",{method:"POST",body:JSON.stringify({p_category:category,p_subject:subject,p_description:description,p_delivery_order_id:deliveryOrderId})});
    },
    async listRiderSupportTickets() {
      return request("/rest/v1/rpc/rider_list_support_tickets",{method:"POST",body:"{}"});
    },
    async addRiderSupportMessage(ticketId,message) {
      return request("/rest/v1/rpc/rider_add_support_message",{method:"POST",body:JSON.stringify({p_ticket_id:ticketId,p_message:message})});
    },
    async adminListRiderSupportTickets(status="all") {
      return request("/rest/v1/rpc/admin_list_rider_support_tickets",{method:"POST",body:JSON.stringify({p_status:status})});
    },
    async adminUpdateRiderSupportTicket({ticketId,status,priority=null,message=null}) {
      return request("/rest/v1/rpc/admin_update_rider_support_ticket",{method:"POST",body:JSON.stringify({p_ticket_id:ticketId,p_status:status,p_priority:priority,p_message:message})});
    },
  };
}
