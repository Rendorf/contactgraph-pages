const sourceOrder = { meeting: 0, followup: 1, message: 2, occasion: 3 };

function text(value, fallback = "") {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function entryDate(value) {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}(?:[T ][0-9:.+-Z]+)?$/.test(raw)) return "";
  return raw.includes("T") ? raw : `${raw.slice(0, 10)}T12:00:00Z`;
}

/** @param {{contactId:string, meetings?:any[], followups?:{actions?:any[]}, messages?:any[], states?:any[]}} input */
export function timelineEntries({ contactId, meetings = [], followups = {}, messages = [], states = [] }) {
  const entries = [];
  for (const meeting of meetings) {
    if (!(meeting.contact_ids ?? [meeting.contact_id]).includes(contactId)) continue;
    const occurredAt = entryDate(meeting.date);
    if (!occurredAt) continue;
    entries.push({ id: `meeting:${meeting.id}`, source: "meeting", occurred_at: occurredAt, title: "Meeting", summary: text(meeting.insights, "Meeting note"), status: "recorded" });
  }
  for (const action of followups.actions ?? []) {
    if (action.contact_id !== contactId) continue;
    const occurredAt = entryDate(action.completed_on || action.due_date || action.updated_at || action.created_at);
    if (!occurredAt) continue;
    entries.push({ id: `followup:${action.id}`, source: "followup", occurred_at: occurredAt, title: text(action.title, "Follow-up"), summary: action.completed_on ? "Completed follow-up" : "Relationship reminder", status: action.status || (action.completed_on ? "done" : "open") });
  }
  for (const message of messages) {
    if (message.contact_id !== contactId) continue;
    const occurredAt = entryDate(message.sent_at || message.created_at);
    if (!occurredAt) continue;
    entries.push({ id: `message:${message.sequence}`, source: "message", occurred_at: occurredAt, title: text(message.holiday_title || message.holiday_id, "Message"), summary: text(message.content, "Saved message"), status: message.status || "generated" });
  }
  for (const state of states) {
    if (state.event_type !== "birthday" || state.source_id !== contactId) continue;
    const occurredAt = entryDate(state.changed_at || state.occurrence_date);
    if (!occurredAt) continue;
    entries.push({ id: `occasion:${state.id}`, source: "occasion", occurred_at: occurredAt, title: "Birthday occasion", summary: state.status === "handled" ? "Marked handled" : state.status === "no_action" ? "No action needed" : "Reopened", status: state.status });
  }
  return entries.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || (sourceOrder[a.source] ?? 9) - (sourceOrder[b.source] ?? 9) || a.id.localeCompare(b.id));
}

/** @param {{occurred_at:string,id:string}} entry */
export function encodeTimelineCursor(entry) {
  const bytes = new TextEncoder().encode(JSON.stringify({ occurred_at: entry.occurred_at, id: entry.id }));
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** @param {string | null | undefined} value */
export function decodeTimelineCursor(value) {
  if (!value) return null;
  if (typeof value !== "string" || value.length > 500 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid timeline cursor.");
  try {
    const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(padded), character => character.charCodeAt(0))));
    if (!parsed || typeof parsed.occurred_at !== "string" || typeof parsed.id !== "string" || parsed.id.length > 300 || !entryDate(parsed.occurred_at)) throw new Error();
    return parsed;
  } catch {
    throw new Error("Invalid timeline cursor.");
  }
}

/** @param {any[]} entries @param {number} limit @param {string | null | undefined} cursorValue */
export function paginateTimeline(entries, limit, cursorValue) {
  const cursor = decodeTimelineCursor(cursorValue);
  const start = cursor ? entries.findIndex((entry) => entry.occurred_at === cursor.occurred_at && entry.id === cursor.id) + 1 : 0;
  if (cursor && start === 0) throw new Error("Invalid timeline cursor.");
  const items = entries.slice(start, start + limit);
  const hasMore = start + items.length < entries.length;
  return { items, next_cursor: hasMore && items.length ? encodeTimelineCursor(items.at(-1)) : null };
}

export const TIMELINE_LIMIT_ERROR = "Timeline limit must be from 1 to 100.";
const PERMISSION_ERROR = "You do not have permission for this action.";

/** @param {string | null | undefined} value The raw `limit` query value; empty means the default of 30. */
export function timelineLimit(value) {
  const raw = value === null || value === undefined || value === "" ? "30" : String(value);
  if (!/^\d{1,3}$/.test(raw)) return null;
  const limit = Number(raw);
  return limit >= 1 && limit <= 100 ? limit : null;
}

/**
 * Route logic shared by the Mac/Hermes server and the Firebase build for `GET /api/contacts/:id/timeline` (B-028).
 * Validation happens before any read; loaders run only for the permissions the role holds, so a role never receives
 * entry types it may not see. Client mistakes come back as `{ status, body }`; only unexpected failures throw.
 * @param {{
 *   contactId: unknown,
 *   limit?: string | null,
 *   cursor?: string | null,
 *   can: (permission: string) => boolean,
 *   contactExists: (contactId: string) => Promise<boolean>,
 *   load: { meetings: () => Promise<any[]>, followups: () => Promise<{ actions?: any[] }>, messages: () => Promise<any[]>, states: () => Promise<any[]> },
 * }} input
 * @returns {Promise<{ status: number, body: Record<string, unknown> }>}
 */
export async function timelineRoute({ contactId, limit = null, cursor = null, can, contactExists, load }) {
  if (!can("contacts.view")) return { status: 403, body: { error: PERMISSION_ERROR } };
  if (typeof contactId !== "string" || !contactId || contactId.length > 200 || /[\u0000-\u001f]/.test(contactId)) return { status: 400, body: { error: "Invalid contact id." } };
  const pageSize = timelineLimit(limit);
  if (pageSize === null) return { status: 400, body: { error: TIMELINE_LIMIT_ERROR } };
  try { decodeTimelineCursor(cursor); } catch { return { status: 400, body: { error: "Invalid timeline cursor." } }; }
  if (!await contactExists(contactId)) return { status: 404, body: { error: "Contact not found." } };
  const [meetings, followups, messages, states] = await Promise.all([
    can("meetings.view") ? load.meetings() : Promise.resolve([]),
    can("followups.view") ? load.followups() : Promise.resolve({ actions: [] }),
    can("drafts.view") ? load.messages() : Promise.resolve([]),
    load.states(),
  ]);
  try {
    return { status: 200, body: paginateTimeline(timelineEntries({ contactId, meetings, followups, messages, states }), pageSize, cursor) };
  } catch (error) {
    if (error instanceof Error && error.message === "Invalid timeline cursor.") return { status: 400, body: { error: error.message } };
    throw error;
  }
}

/**
 * When one copy proxies the timeline to another copy, a refusal there must reach the client with the same status
 * instead of a generic 500 (B-028). Returns null for anything that is not a client-side status from the other copy.
 * @param {unknown} error An error carrying the other copy's HTTP `status`.
 */
export function timelineProxyResponse(error) {
  const status = error && typeof error === "object" && "status" in error ? Number(error.status) : NaN;
  if (status === 403) return { status, body: { error: PERMISSION_ERROR } };
  if (status === 404) return { status, body: { error: "Contact not found." } };
  if (status === 400) return { status, body: { error: error instanceof Error && error.message ? error.message : "Invalid timeline request." } };
  return null;
}
