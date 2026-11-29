const MAX_EVENTS = 1000;
const ALLOWED = new Set(["order.assigned", "rider.assignment.accepted", "rider.assignment.rejected", "order.status.changed"]);

export function enqueueSyncEvent(db, { eventId, type, aggregateId, actorType = "system", actorId = null, occurredAt = new Date().toISOString(), payload = {} }) {
  if (!db || !Array.isArray(db.syncOutbox)) throw new Error("La bandeja de sincronización no está inicializada.");
  if (!eventId || !ALLOWED.has(type) || !aggregateId || !payload || typeof payload !== "object") throw new Error("Evento de sincronización inválido.");
  const existing = db.syncOutbox.find(event => event.eventId === eventId);
  if (existing) return { created: false, event: existing };
  const event = { eventId, type, aggregateId, actorType, actorId, occurredAt, payload: structuredCloneSafe(payload), status: "pending", attempts: 0, lastAttemptAt: null, lastError: null, acknowledgedAt: null };
  db.syncOutbox.unshift(event);
  db.syncOutbox = db.syncOutbox.slice(0, MAX_EVENTS);
  return { created: true, event };
}

export function pendingSyncEvents(db) { return (db?.syncOutbox || []).filter(event => event.status === "pending" || event.status === "failed"); }
export function acknowledgeSyncEvents(db, eventIds, at = new Date().toISOString()) {
  const ids = new Set(eventIds); let count = 0;
  for (const event of db?.syncOutbox || []) if (ids.has(event.eventId) && event.status !== "acknowledged") { event.status = "acknowledged"; event.acknowledgedAt = at; event.lastError = null; count++; }
  return count;
}
export function recordSyncFailure(db, eventIds, error, at = new Date().toISOString()) {
  const ids = new Set(eventIds); let count = 0;
  for (const event of db?.syncOutbox || []) if (ids.has(event.eventId) && event.status !== "acknowledged") { event.status = "failed"; event.attempts += 1; event.lastAttemptAt = at; event.lastError = String(error || "Error de sincronización").slice(0, 300); count++; }
  return count;
}
export function markSyncAttempt(db, eventIds, at = new Date().toISOString()) {
  const ids = new Set(eventIds);
  for (const event of db?.syncOutbox || []) if (ids.has(event.eventId) && event.status !== "acknowledged") { event.attempts += 1; event.lastAttemptAt = at; event.status = "pending"; event.lastError = null; }
}
export function exportSyncBatch(db) {
  return { schema: "jazbelx.delivery.sync-batch.v1", exportedAt: new Date().toISOString(), events: pendingSyncEvents(db).map(({ status, attempts, lastAttemptAt, lastError, acknowledgedAt, ...event }) => event) };
}
function structuredCloneSafe(value) { return JSON.parse(JSON.stringify(value)); }
