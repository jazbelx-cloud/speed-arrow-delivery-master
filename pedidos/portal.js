/* SPEED ARROW merchant portal — persistent, refreshable merchant session */
const API = "https://vznwhugakgeqxruhjldn.supabase.co/functions/v1/speed-arrow-merchant-portal";
const $ = (id) => document.getElementById(id);
const SESSION_KEYS = ["sa_portal_session","sa_portal_refresh","sa_portal_expiry","sa_portal_location"];
function readPersistent(key) {
  const saved = localStorage.getItem(key);
  if (saved) return saved;
  const legacy = sessionStorage.getItem(key);
  if (legacy) localStorage.setItem(key, legacy);
  sessionStorage.removeItem(key);
  return legacy || "";
}
let sessionToken = readPersistent("sa_portal_session");
let refreshToken = readPersistent("sa_portal_refresh");
let sessionExpiresAt = Number(readPersistent("sa_portal_expiry") || 0);
let selectedLocationId = readPersistent("sa_portal_location");
let activeLocations = [];
let activeQuote = null;
let refreshTimer = null;
let knownOrderStates = new Map();

async function call(action, payload = {}) {
  const headers = { "Content-Type": "application/json", Accept: "application/json" };
  if (sessionToken) headers.Authorization = "Bearer " + sessionToken;
  const requestBody = { ...payload, action };
  if (selectedLocationId && !Object.prototype.hasOwnProperty.call(requestBody, "location_id")) {
    requestBody.location_id = selectedLocationId;
  }
  let response;
  try {
    response = await fetch(API, {
      method: "POST",
      headers,
      cache: "no-store",
      body: JSON.stringify(requestBody),
    });
  } catch {
    throw new Error("No se pudo conectar con SPEED ARROW. Comprueba tu conexión e inténtalo de nuevo.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "PORTAL_REQUEST_FAILED");
  return data;
}

async function refreshSession() {
  if (!refreshToken) throw new Error("La sesión no tiene un token de renovación. Inicia sesión una vez más.");
  let response;
  try {
    response = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ action: "refresh", refresh_token: refreshToken }),
    });
  } catch {
    throw new Error("No hay conexión para renovar tu sesión. Conservamos tu acceso; vuelve a intentarlo con internet.");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token || !data.refresh_token) {
    if (response.status === 401) logout();
    throw new Error(data.error || "No se pudo renovar la sesión. Comprueba tu conexión e inténtalo de nuevo.");
  }
  saveSession(data);
}
function saveSession(data) {
  if (!data?.access_token || !data?.refresh_token) throw new Error("La respuesta de acceso no contiene una sesión completa.");
  sessionToken = data.access_token;
  refreshToken = data.refresh_token;
  sessionExpiresAt = Date.now() + Math.max(60, Number(data.expires_in || 3600)) * 1000;
  localStorage.setItem("sa_portal_session", sessionToken);
  localStorage.setItem("sa_portal_refresh", refreshToken);
  localStorage.setItem("sa_portal_expiry", String(sessionExpiresAt));
}
function money(cents, currency = "MXN") {
  return new Intl.NumberFormat("es-MX", { style: "currency", currency }).format(Number(cents || 0) / 100);
}
function showError(id, error) { $(id).textContent = error?.message || String(error); }
function statusLabel(status) {
  const labels = {
    pending: "Pendiente de asignación", quoted: "Cotizado", accepted: "Aceptado",
    preparing: "En preparación", ready: "Listo para recolección",
    assigned: "Repartidor asignado", rider_assigned: "Repartidor asignado",
    picked_up: "Recolectado", collected: "Recolectado", in_transit: "En camino",
    delivered: "Entregado", cancelled: "Cancelado", failed: "Incidencia",
  };
  return labels[status] || String(status || "En proceso").replaceAll("_", " ");
}
function safeText(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value == null ? "" : String(value);
  return node;
}
function renderOrders(orders) {
  const list = $("ordersList");
  list.replaceChildren();
  if (!orders.length) {
    list.append(safeText("p", "muted", "Aún no tienes solicitudes de envío."));
    return;
  }
  for (const order of orders) {
    const card = safeText("article", "order", "");
    const head = safeText("div", "order-head", "");
    head.append(safeText("b", "", order.order_code || "Envío"));
    head.append(safeText("span", "order-status", statusLabel(order.status)));
    card.append(head);
    const address = order.delivery_address?.label || order.delivery_address?.formatted_address || "Destino registrado";
    card.append(safeText("p", "order-address", address));
    const paymentMethod = order.source_order_snapshot?.payment_method;
    if (paymentMethod) card.append(safeText("small", "order-payment", paymentMethod === "card_delivery_fee" ? "Pago con tarjeta: solo envío" : "Pago en negocio"));
    const businessAmountCents = Number(order.source_order_snapshot?.business_payment_amount_cents || 0);
    if (paymentMethod === "pay_at_business" && businessAmountCents > 0) card.append(safeText("strong", "order-payment-amount", "A cobrar en negocio: " + money(businessAmountCents, "MXN")));
    const notes = order.source_order_snapshot?.delivery_notes;
    if (notes) card.append(safeText("p", "order-notes", "Notas: " + notes));
    if (order.rider_name) {
      card.append(safeText("p", "order-rider", "Repartidor: " + order.rider_name));
    } else if (!["delivered", "cancelled"].includes(order.status)) {
      card.append(safeText("p", "order-rider muted", "Buscando repartidor disponible…"));
    }
    const location = order.rider_location;
    if (location && Number.isFinite(Number(location.latitude)) && Number.isFinite(Number(location.longitude))) {
      const link = safeText("a", "tracking-link", "Ver ubicación del repartidor");
      link.href = "https://www.google.com/maps?q=" + encodeURIComponent(location.latitude + "," + location.longitude);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      card.append(link);
    }
    if (order.price_total_cents != null) card.append(safeText("small", "order-price", money(order.price_total_cents, order.price_currency || "MXN")));
    const previous = knownOrderStates.get(order.id);
    if (previous && previous !== order.status && "Notification" in window && Notification.permission === "granted") {
      new Notification("Actualización de tu envío " + (order.order_code || ""), { body: statusLabel(order.status) });
    }
    knownOrderStates.set(order.id, order.status);
    list.append(card);
  }
}
function renderLocations(locations) {
  activeLocations = Array.isArray(locations) ? locations : [];
  const select = $("branchSelect");
  if (!select) return;
  const previous = selectedLocationId;
  select.replaceChildren();
  for (const location of locations || []) {
    const option = document.createElement("option");
    option.value = location.id;
    option.textContent = location.name || "Sucursal";
    select.append(option);
  }
  if (!locations?.length) return;
  selectedLocationId = locations.some((l) => l.id === previous) ? previous : locations[0].id;
  select.value = selectedLocationId;
  localStorage.setItem("sa_portal_location", selectedLocationId);
  select.disabled = locations.length < 2;
  renderPickupAddress();
}
function renderPickupAddress() {
  const box = $("pickupAddress");
  if (!box) return;
  const location = activeLocations.find((item) => String(item.id) === String(selectedLocationId));
  if (!location) {
    box.textContent = activeLocations.length
      ? "Selecciona una sucursal para cargar su dirección."
      : "No hay sucursales activas disponibles para esta cuenta.";
    return;
  }

  let address = location.address ?? location.pickup_address ?? location.address_data ?? null;
  if (typeof address === "string") {
    const raw = address.trim();
    if (raw.startsWith("{") || raw.startsWith("[")) {
      try { address = JSON.parse(raw); } catch { /* conservar la dirección como texto */ }
    }
  }
  const values = typeof address === "string" ? [address] : [
    address?.formatted, address?.formatted_address, address?.label, address?.address_line,
    address?.street, address?.number, address?.neighborhood, address?.colony,
    address?.city, address?.municipality, address?.state, address?.country,
  ];
  const formatted = values.filter((value) => typeof value === "string" && value.trim()).join(", ")
    || [location.address_line, location.street, location.neighborhood, location.city, location.state, location.country]
      .filter((value) => typeof value === "string" && value.trim()).join(", ");
  box.textContent = formatted || "La sucursal no tiene una dirección registrada. Contacta a soporte antes de solicitar el envío.";
}
async function loadDashboard() {
  const data = await call("dashboard");
  $("merchantName").textContent = data.merchant || "tu negocio";
  renderLocations(data.locations || []);
  const orders = data.orders || [];
  $("totalCount").textContent = orders.length;
  $("activeCount").textContent = orders.filter((o) => !["delivered", "cancelled"].includes(o.status)).length;
  $("doneCount").textContent = orders.filter((o) => o.status === "delivered").length;
  renderOrders(orders);
}
function enter() {
  $("loginView").hidden = true;
  $("appView").hidden = false;
  loadDashboard().catch((error) => {
    showError("deliveryError", error);
    if (/INVALID_SESSION|AUTH_REQUIRED|MERCHANT_ACCESS_REQUIRED/.test(error.message)) logout();
  });
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = setInterval(() => {
    if (document.visibilityState !== "visible") return;
    const task = sessionExpiresAt && sessionExpiresAt - Date.now() < 10 * 60 * 1000
      ? refreshSession()
      : Promise.resolve();
    task.then(loadDashboard).catch((error) => showError("deliveryError", error));
  }, 60000);
}
function logout() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  sessionToken = "";
  refreshToken = "";
  sessionExpiresAt = 0;
  selectedLocationId = "";
  activeQuote = null;
  knownOrderStates.clear();
  SESSION_KEYS.forEach((key) => localStorage.removeItem(key));
  SESSION_KEYS.forEach((key) => sessionStorage.removeItem(key));
  $("appView").hidden = true;
  $("loginView").hidden = false;
}

$("accessRequestForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = $("accessRequestForm");
  const button = form.querySelector('button[type="submit"]');
  $("accessRequestError").textContent = "";
  $("accessRequestStatus").textContent = "";
  const payload = {
    business_name: $("businessName").value.trim(),
    phone: $("businessPhone").value.trim(),
    address: $("businessAddress").value.trim(),
    business_type: $("businessType").value,
  };
  button.disabled = true;
  button.textContent = "Enviando…";
  try {
    const result = await call("self_register", {...payload, password: $("registerPin").value});
    if (!result.access_token || !result.refresh_token) throw new Error("No se recibió una sesión válida.");
    saveSession(result);
    form.reset();
    enter();

  } catch (error) {
    $("accessRequestError").textContent = error.message === "PHONE_ALREADY_REGISTERED"
      ? "Este teléfono ya tiene una cuenta. Inicia sesión con tu contraseña."
      : error.message;
  } finally {
    button.disabled = false;
    button.innerHTML = 'Crear cuenta y entrar <span>→</span>';
  }
});

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("loginError").textContent = "";
  const button = $("loginForm").querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const identity = $("phone").value.trim();
    const data = await call("login", { ...(identity.includes("@") ? { email: identity.toLowerCase() } : { phone: identity }), password: $("pin").value });
    if (!data.access_token || !data.refresh_token) throw new Error("No se recibió una sesión válida.");
    saveSession(data);
    enter();
  } catch (error) {
    showError("loginError", error);
  } finally {
    button.disabled = false;
  }
});
$("requestActivationBtn")?.addEventListener("click", async () => {
  const button = $("requestActivationBtn");
  const status = $("activationStatus");
  const error = $("activationError");
  status.textContent = "";
  error.textContent = "";
  button.disabled = true;
  try {
    const result = await call("request_activation_code");
    status.textContent = result.message || "Solicitud de código procesada.";
  } catch (err) {
    error.textContent = err.message === "ALREADY_ACTIVATED"
      ? "Esta cuenta ya fue activada. Inicia sesión con tu teléfono y PIN."
      : err.message === "OTP_DELIVERY_UNAVAILABLE"
        ? "El proveedor SMS no está disponible o no está configurado. No se pudo enviar el código."
        : err.message;
  } finally {
    button.disabled = false;
  }
});

$("activationForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = $("activationError");
  error.textContent = "";
  const pin = $("activationPin").value;
  if (pin !== $("activationPinConfirm").value) {
    error.textContent = "Los PIN no coinciden.";
    return;
  }
  const button = $("activationForm").querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await call("complete_activation", {
      otp: $("activationOtp").value.trim(),
      pin,
    });
    if (!result.access_token || !result.refresh_token) throw new Error("No se recibió una sesión válida.");
    saveSession(result);
    $("activationForm").reset();
    enter();
  } catch (err) {
    const messages = {
      OTP_INVALID_OR_EXPIRED: "El código es incorrecto o venció. Solicita uno nuevo.",
      PHONE_VERIFICATION_REQUIRED: "No se pudo confirmar el teléfono. Solicita un nuevo código.",
      PORTAL_PROVISIONING_FAILED: "No se pudo habilitar Rice Box. Intenta de nuevo o contacta a SPEED ARROW.",
      PIN_SETUP_FAILED_RETRY_ACTIVATION: "El acceso quedó verificado, pero no se pudo guardar el PIN. Solicita un nuevo código e inténtalo otra vez.",
      ALREADY_ACTIVATED: "Esta cuenta ya fue activada. Inicia sesión con tu teléfono y PIN.",
      ACTIVATION_RATE_LIMITED: "Por seguridad, solo se permite un SMS cada 60 segundos y hasta 5 solicitudes en 24 horas.",
      PIN_SETUP_FAILED: "No se pudo guardar el PIN. El código fue verificado; solicita otro e inténtalo de nuevo.",
    };
    error.textContent = messages[err.message] || err.message;
  } finally {
    button.disabled = false;
  }
});

function syncBusinessPaymentAmount() {
  const isBusiness = $("paymentMethod").value === "pay_at_business";
  $("businessPaymentAmountWrap").hidden = !isBusiness;
  $("businessPaymentAmount").required = isBusiness;
  if (!isBusiness) $("businessPaymentAmount").value = "";
}
$("paymentMethod").addEventListener("change", syncBusinessPaymentAmount);
syncBusinessPaymentAmount();

$("quoteBtn").addEventListener("click", async () => {
  activeQuote = null;
  $("quoteBox").hidden = true;
  $("deliveryError").textContent = "";
  const button = $("quoteBtn");
  button.disabled = true;
  try {
    const data = await call("quote", { destination_address: $("destination").value.trim() });
    activeQuote = {
      id: data.quote_id,
      amount_cents: data.amount_cents,
      currency: data.currency || "MXN",
      distance_km: data.distance_km,
      estimated_minutes: data.estimated_minutes,
      expires_at: data.expires_at,
    };
    $("quoteAmount").textContent = money(activeQuote.amount_cents, activeQuote.currency);
    $("quoteDetail").textContent = Number(activeQuote.distance_km).toFixed(1) + " km por ruta vial · " + activeQuote.estimated_minutes + " min estimados. Cotización válida hasta " + new Date(activeQuote.expires_at).toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" }) + ".";
    $("quoteBox").hidden = false;
  } catch (error) {
    showError("deliveryError", error);
  } finally {
    button.disabled = false;
  }
});
$("deliveryForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("deliveryError").textContent = "";
  if (!activeQuote) { showError("deliveryError", "Primero calcula la cotización."); return; }
  if (Date.now() >= new Date(activeQuote.expires_at).getTime()) {
    activeQuote = null;
    $("quoteBox").hidden = true;
    showError("deliveryError", "La cotización venció. Calcula una nueva antes de confirmar.");
    return;
  }
  const button = $("deliveryForm").querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const paymentMethod = $("paymentMethod").value;
    const businessAmount = Number($("businessPaymentAmount").value);
    if (paymentMethod === "pay_at_business" && (!Number.isFinite(businessAmount) || businessAmount <= 0)) {
      throw new Error("Indica cuánto pagará el cliente en el negocio.");
    }
    const sourceOrderId = "portal-" + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(36).slice(2));
    const result = await call("create_order", {
      quote_id: activeQuote.id,
      source_order_id: sourceOrderId,
      recipient_name: $("recipient").value.trim(),
      recipient_phone: $("recipientPhone").value.trim(),
      cargo_description: $("cargo").value.trim(),
      payment_method: paymentMethod,
      business_payment_amount_cents: paymentMethod === "pay_at_business" ? Math.round(businessAmount * 100) : null,
      delivery_notes: $("deliveryNotes").value.trim(),
    });
    activeQuote = null;
    $("quoteBox").hidden = true;
    $("deliveryForm").reset();
    $("deliveryError").textContent = "Solicitud registrada: " + (result.order_code || result.delivery_id);
    await loadDashboard();
  } catch (error) {
    showError("deliveryError", error);
  } finally {
    button.disabled = false;
  }
});
$("refreshBtn").addEventListener("click", () => loadDashboard().catch((error) => showError("deliveryError", error)));
$("logoutBtn").addEventListener("click", logout);
$("branchSelect")?.addEventListener("change", async () => {
  selectedLocationId = $("branchSelect").value;
  localStorage.setItem("sa_portal_location", selectedLocationId);
  renderPickupAddress();
  renderPickupAddress();
  await loadDashboard().catch((error) => showError("deliveryError", error));
});
if ("Notification" in window && Notification.permission === "default") {
  // Permission is requested only after a signed-in merchant explicitly opts in.
  $("enableNotificationsBtn")?.addEventListener("click", () => Notification.requestPermission());
}
async function restorePersistentSession() {
  if (!refreshToken) {
    if (sessionToken && sessionExpiresAt > Date.now()) { enter(); return; }
    logout();
    return;
  }
  try {
    if (!sessionToken || !sessionExpiresAt || sessionExpiresAt - Date.now() < 5 * 60 * 1000) await refreshSession();
    enter();
  } catch (error) {
    if (sessionToken && sessionExpiresAt > Date.now()) {
      enter();
      showError("deliveryError", error);
    } else {
      $("loginView").hidden = false;
      $("appView").hidden = true;
      showError("loginError", error);
    }
  }
}
let merchantRestoreInFlight = false;
async function resumeMerchantSession() {
  if (merchantRestoreInFlight || !refreshToken) return;
  merchantRestoreInFlight = true;
  try {
    if (!sessionToken || !sessionExpiresAt || sessionExpiresAt - Date.now() < 5 * 60 * 1000) await refreshSession();
    if (!$("appView").hidden) await loadDashboard();
    else await restorePersistentSession();
  } catch (error) {
    if (sessionToken && sessionExpiresAt > Date.now()) showError("deliveryError", error);
    else showError("loginError", error);
  } finally {
    merchantRestoreInFlight = false;
  }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") resumeMerchantSession(); });
window.addEventListener("pageshow", () => resumeMerchantSession());
window.addEventListener("online", () => resumeMerchantSession());
restorePersistentSession();
