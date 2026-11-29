export const SYNC_SCHEMA = "jazbelx.delivery.sync-batch.v1";
export const MAX_SYNC_EVENTS = 100;
export const ALLOWED_SYNC_TYPES = new Set([
  "order.assigned",
  "rider.assignment.accepted",
  "rider.assignment.rejected",
  "order.status.changed",
]);

export function validateSyncBatch(batch) {
  if (!batch || typeof batch !== "object" || batch.schema !== SYNC_SCHEMA || !Array.isArray(batch.events)) {
    return { ok: false, code: "INVALID_BATCH" };
  }
  if (batch.events.length < 1 || batch.events.length > MAX_SYNC_EVENTS) return { ok: false, code: "BATCH_SIZE" };
  const seen = new Set();
  for (const event of batch.events) {
    if (!event || typeof event !== "object" || typeof event.eventId !== "string" || event.eventId.length < 8 || event.eventId.length > 180) return { ok: false, code: "INVALID_EVENT_ID" };
    if (seen.has(event.eventId)) return { ok: false, code: "DUPLICATE_EVENT_IN_BATCH" };
    seen.add(event.eventId);
    if (!ALLOWED_SYNC_TYPES.has(event.type)) return { ok: false, code: "INVALID_EVENT_TYPE" };
    if (typeof event.aggregateId !== "string" || !event.aggregateId.trim() || event.aggregateId.length > 120) return { ok: false, code: "INVALID_AGGREGATE" };
    if (typeof event.occurredAt !== "string" || !Number.isFinite(Date.parse(event.occurredAt))) return { ok: false, code: "INVALID_TIMESTAMP" };
    if (!event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) return { ok: false, code: "INVALID_PAYLOAD" };
  }
  return { ok: true, count: batch.events.length };
}
