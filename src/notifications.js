const TERMINAL = new Set(["delivered", "cancelled"]);

export function enqueueNotification(db, { eventKey, type, title, message, recipientType = "operator", recipientId = null, orderId = null }) {
  if (!db || !Array.isArray(db.notifications)) throw new Error("El almacén de notificaciones no está inicializado.");
  if (!eventKey || !title || !message) throw new Error("La notificación requiere evento, título y mensaje.");
  const existing = db.notifications.find(n => n.eventKey === eventKey && n.recipientType === recipientType && n.recipientId === recipientId);
  if (existing) return { created: false, notification: existing };
  const notification = {
    id: `NT-${Date.now()}-${db.notifications.length + 1}`,
    eventKey, type: type || "info", title, message, recipientType, recipientId, orderId,
    readAt: null, createdAt: new Date().toISOString(), channel: "in_app"
  };
  db.notifications.unshift(notification);
  db.notifications = db.notifications.slice(0, 500);
  return { created: true, notification };
}

export function markNotificationRead(db, notificationId, at = new Date().toISOString()) {
  const item = db.notifications?.find(n => n.id === notificationId);
  if (!item) return false;
  if (!item.readAt) item.readAt = at;
  return true;
}

export function markAllNotificationsRead(db, at = new Date().toISOString()) {
  let changed = 0;
  for (const item of db.notifications || []) if (!item.readAt) { item.readAt = at; changed++; }
  return changed;
}

export function unreadNotificationCount(db, recipientType = "operator", recipientId = null) {
  return (db.notifications || []).filter(n => !n.readAt && n.recipientType === recipientType && (recipientId === null || n.recipientId === recipientId)).length;
}

export function notificationForAssignment(db, order, rider, eventKey) {
  enqueueNotification(db, { eventKey: `${eventKey}:operator`, type: "assignment", title: "Pedido asignado", message: `${order.id} fue asignado a ${rider.name}.`, recipientType: "operator", orderId: order.id });
  enqueueNotification(db, { eventKey: `${eventKey}:rider:${rider.id}`, type: "assignment", title: "Nueva asignación", message: `Se te asignó el pedido ${order.id}.`, recipientType: "rider", recipientId: rider.id, orderId: order.id });
}

export function notificationForRejection(db, orderId, previousRiderId, result) {
  enqueueNotification(db, { eventKey: `rider-rejected:${orderId}:${Date.now()}:operator`, type: "warning", title: "Rechazo de asignación", message: `${previousRiderId} rechazó ${orderId}. ${result.reason}`, recipientType: "operator", orderId });
  if (result.assigned && result.riderId) enqueueNotification(db, { eventKey: `reassigned:${orderId}:${result.riderId}`, type: "assignment", title: "Pedido reasignado", message: `${orderId} fue reasignado a ${db.riders.find(r => r.id === result.riderId)?.name || result.riderId}.`, recipientType: "rider", recipientId: result.riderId, orderId });
}

export function notificationForOrderStatus(db, order, oldStatus, newStatus, eventKey) {
  enqueueNotification(db, { eventKey: `${eventKey}:operator`, type: newStatus === "cancelled" ? "warning" : "status", title: `Actualización ${order.id}`, message: `El pedido cambió de ${oldStatus} a ${newStatus}.`, recipientType: "operator", orderId: order.id });
  if (order.riderId && !TERMINAL.has(newStatus)) enqueueNotification(db, { eventKey: `${eventKey}:rider:${order.riderId}`, type: "status", title: `Actualización ${order.id}`, message: `El estado del pedido ahora es ${newStatus}.`, recipientType: "rider", recipientId: order.riderId, orderId: order.id });
}

export function notificationForRiderResponse(db, order, riderId, response, at = new Date().toISOString()) {
  if (!db || !Array.isArray(db.notifications) || !order?.id || !riderId || !["accepted", "rejected"].includes(response)) {
    throw new Error("Respuesta de repartidor incompleta o inválida.");
  }
  const eventKey = `rider-response:${order.id}:${riderId}:${response}`;
  return enqueueNotification(db, {
    eventKey,
    type: response === "accepted" ? "status" : "warning",
    title: response === "accepted" ? "Asignación aceptada" : "Asignación rechazada",
    message: `El repartidor ${riderId} ${response === "accepted" ? "aceptó" : "rechazó"} el pedido ${order.id}.`,
    recipientType: "operator",
    orderId: order.id
  });
}
