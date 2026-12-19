/* SPEED ARROW merchant portal — independent pedidos.ofertzone.com */
const API = "https://vznwhugakgeqxruhjldn.supabase.co/functions/v1/speed-arrow-merchant-portal";
const $ = (id) => document.getElementById(id);
let sessionToken = sessionStorage.getItem("sa_portal_session") || "";
let selectedLocationId = sessionStorage.getItem("sa_portal_location") || "";
let activeQuote = null;
let refreshTimer = null;
let knownOrderStates = new Map();

async function call(action, payload = {}) {
  const headers = { "Content-Type": "application/json" };
  if (action !== "login" && sessionToken) headers.Authorization = "Bearer " + sessionToken;
  const response = await fetch(API, {
    method: "POST",
    headers,
    cache: "no-store",
    body: JSON.stringify({ action, ...(action === "dashboard" && selectedLocationId ? { location_id: selectedLocationId } : {}), ...payload }),
  });
  const data = await response.json().catch(() => ({ error: "Respuesta inválida del servidor" }));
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
  refreshTimer = setInterval(() => loadDashboard().catch((error) => showError("deliveryError", error)), 20000);
}
function logout() {
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  sessionToken = "";
  activeQuote = null;
  sessionStorage.removeItem("sa_portal_session");
  sessionStorage.removeItem("sa_portal_location");
  $("appView").hidden = true;
  $("loginView").hidden = false;
}
$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("loginError").textContent = "";
  const button = $("loginForm").querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const data = await call("login", { phone: $("phone").value.trim(), pin: $("pin").value });
    sessionToken = data.access_token;
    if (!sessionToken) throw new Error("No se recibió una sesión válida.");
    sessionStorage.setItem("sa_portal_session", sessionToken);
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
