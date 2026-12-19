/* SPEED ARROW merchant portal — independent pedidos.ofertzone.com */
const API = "https://vznwhugakgeqxruhjldn.supabase.co/functions/v1/speed-arrow-merchant-portal";
const $ = (id) => document.getElementById(id);
let sessionToken = sessionStorage.getItem("sa_portal_session") || "";
let refreshToken = sessionStorage.getItem("sa_portal_refresh") || "";
let sessionExpiresAt = Number(sessionStorage.getItem("sa_portal_expiry") || 0);
let selectedLocationId = sessionStorage.getItem("sa_portal_location") || "";
let activeQuote = null;
let refreshTimer = null;
let knownOrderStates = new Map();

async function refreshSession() {
  if (!refreshToken) throw new Error("La sesión venció. Inicia sesión nuevamente.");
  const response = await fetch(API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ action: "refresh", refresh_token: refreshToken }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token || !data.refresh_token) {
    logout();
    throw new Error("La sesión venció. Inicia sesión nuevamente.");
  }
  saveSession(data);
}
function saveSession(data) {
  sessionToken = data.access_token;
  refreshToken = data.refresh_token;
  sessionExpiresAt = Date.now() + Math.max(60, Number(data.expires_in || 3600)) * 1000;
  sessionStorage.setItem("sa_portal_session", sessionToken);
  sessionStorage.setItem("sa_portal_refresh", refreshToken);
  sessionStorage.setItem("sa_portal_expiry", String(sessionExpiresAt));
}
async function call(action, payload = {}, retried = false) {
  const headers = { "Content-Type": "application/json" };
  if (action !== "login" && action !== "refresh" && sessionToken) headers.Authorization = "Bearer " + sessionToken;
  const response = await fetch(API, {
    method: "POST",
    headers,
    cache: "no-store",
    body: JSON.stringify({ action, ...( ["dashboard", "quote", "create_order"].includes(action) && selectedLocationId ? { location_id: selectedLocationId } : {}), ...payload }),
  });
  const data = await response.json().catch(() => ({ error: "Respuesta inválida del servidor" }));
  if (response.status === 401 && action !== "login" && action !== "refresh" && !retried && refreshToken) {
    await refreshSession();
    return call(action, payload, true);
  }
  if (!response.ok) {
    if (response.status === 401 && action !== "login") logout();
    throw new Error(data.error || "No fue posible completar la solicitud");
  }
  return data;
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
  sessionStorage.setItem("sa_portal_location", selectedLocationId);
  select.disabled = locations.length < 2;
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
  activeQuote = null;
  sessionStorage.removeItem("sa_portal_session");
  sessionStorage.removeItem("sa_portal_refresh");
  sessionStorage.removeItem("sa_portal_expiry");
  sessionStorage.removeItem("sa_portal_location");
  $("appView").hidden = true;
  $("loginView").hidden = false;
}
const setupPhone = "+526441883752";
$("sendSetupCode")?.addEventListener("click", async () => {
  const button = $("sendSetupCode");
  $("setupError").textContent = "";
  button.disabled = true;
  try {
    await call("setup_send_code", { phone: setupPhone });
    $("setupForm").hidden = false;
    $("setupCode").focus();
    button.textContent = "Reenviar código SMS";
    $("setupError").textContent = "Código enviado. Revisa tus mensajes SMS.";
  } catch (error) {
    showError("setupError", error);
  } finally {
    button.disabled = false;
  }
});
$("setupForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  $("setupError").textContent = "";
  const pin = $("setupPin").value;
  if (pin !== $("setupPinConfirm").value) {
    $("setupError").textContent = "Los PIN no coinciden.";
    return;
  }
  const button = $("setupForm").querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const data = await call("setup_complete", {
      phone: setupPhone,
      code: $("setupCode").value.trim(),
      pin,
    });
    if (!data.setup_complete || !data.access_token || !data.refresh_token) {
      throw new Error("No fue posible completar la activación.");
    }
    $("phone").value = setupPhone;
    $("pin").value = "";
    saveSession(data);
    enter();
  } catch (error) {
    showError("setupError", error);
  } finally {
    button.disabled = false;
  }
});

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("loginError").textContent = "";
  const button = $("loginForm").querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const data = await call("login", { phone: $("phone").value.trim(), pin: $("pin").value });
    if (!data.access_token || !data.refresh_token) throw new Error("No se recibió una sesión válida.");
    saveSession(data);
    enter();
  } catch (error) {
    showError("loginError", error);
  } finally {
    button.disabled = false;
  }
});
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
    const sourceOrderId = "portal-" + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(36).slice(2));
    const result = await call("create_order", {
      quote_id: activeQuote.id,
      source_order_id: sourceOrderId,
      recipient_name: $("recipient").value.trim(),
      recipient_phone: $("recipientPhone").value.trim(),
      cargo_description: $("cargo").value.trim(),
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
  sessionStorage.setItem("sa_portal_location", selectedLocationId);
  await loadDashboard().catch((error) => showError("deliveryError", error));
});
if ("Notification" in window && Notification.permission === "default") {
  // Permission is requested only after a signed-in merchant explicitly opts in.
  $("enableNotificationsBtn")?.addEventListener("click", () => Notification.requestPermission());
}
if (sessionToken) enter();
