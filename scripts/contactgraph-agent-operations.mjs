// Firestore operations for the private Hermes tool bridge. The caller must already
// have a verified service identity and an owner-only Hermes channel identity.
import { randomUUID } from "node:crypto";

const ID = /^[A-Za-z0-9._:+@-]{1,200}$/;
const CHAT = /^(?:telegram:[0-9]{1,24}|web:cg_[A-Za-z0-9_-]{1,100})$/;
const MAX_JSON = 128_000;
const APPROVAL_MS = 10 * 60_000;

// This is an explicit read inventory, not a general Firestore proxy. Permission
// keys mirror scripts/permission_catalog.py; callers must also be active Owners.
export const AGENT_COLLECTIONS = Object.freeze({
  contacts: "contacts.view", meetings: "meetings.view", meeting_recordings: "meetings.view",
  followup_actions: "followups.view", followup_settings: "followups.view",
  meeting_lists: "followups.view", meeting_list_members: "followups.view",
  holidays: "holidays.view", holiday_messages: "drafts.view", holiday_posts: "holidays.view",
  calendar_occurrence_states: "contacts.view", canvases: "canvases.view",
  contact_links: "connections.view", health_profiles: "health.view", health_months: "health.view",
  osint_settings: "osint.view", osint_monitors: "osint.view", osint_feeds: "osint.view",
  osint_items: "osint.view", osint_runs: "osint.view", osint_candidates: "osint.view",
  osint_provider_findings: "osint.view", roles: "users.manage", members: "users.manage",
});

// Only operations whose server validation is reproduced here are executable.
// A failed capability lookup must never fall back to raw document writes.
const WRITES = Object.freeze({
  contacts: { create: "contacts.create", update: "contacts.edit" },
  followup_actions: { create: "followups.manage", update: "followups.manage", delete: "followups.manage" },
  canvases: { create: "canvases.manage", delete: "canvases.manage" },
  holiday_messages: { update: "drafts.manage", delete: "drafts.manage" },
});
const CONTACT_TEXT = new Set(["name", "nickname", "organization", "role", "department", "category", "birthday", "notes", "relationship_status", "follow_up", "interaction_type"]);
const CONTACT_LISTS = new Set(["industries", "topics", "events", "interests", "locations", "groups", "labels"]);
const EDITABLE = Object.freeze({
  contacts: new Set(["id", ...CONTACT_TEXT, ...CONTACT_LISTS, "emails", "phones"]),
  followup_actions: new Set(["id", "contact_id", "title", "due_date", "status", "completed_at", "completed_on"]),
  canvases: new Set(["id", "title", "nodes"]),
  holiday_messages: new Set(["id", "content", "language", "status"]),
});

export class AgentOperationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new AgentOperationError(status, message); };
const validId = value => typeof value === "string" && ID.test(value) && value !== "." && value !== "..";
const object = value => value && typeof value === "object" && !Array.isArray(value);
const boundedText = (value, size) => typeof value === "string" && value.length <= size;
const day = value => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

function validateValue(collection, value, previous) {
  if (!object(value) || JSON.stringify(value).length > MAX_JSON) fail(400, "Invalid record.");
  if (Object.keys(value).some(key => ["photo_url", "pending_sync", "_firestore_update_time", "updated_by", "updated_at", "revision"].includes(key))) fail(400, "Managed record fields cannot be supplied.");
  if (collection === "contacts") {
    if (!boundedText(value.name, 300) || !value.name.trim()) fail(400, "Enter a valid contact name.");
    if (value.notes !== undefined && !boundedText(value.notes, 100_000)) fail(400, "Invalid contact notes.");
    if (value.labels !== undefined && (!Array.isArray(value.labels) || value.labels.some(label => !boundedText(label, 200)))) fail(400, "Invalid contact labels.");
  } else if (collection === "meetings") {
    if (!Array.isArray(value.contact_ids) || !value.contact_ids.length || value.contact_ids.some(id => !validId(id)) || !boundedText(value.insights, 100_000)) fail(400, "Invalid meeting.");
  } else if (collection === "followup_actions") {
    if (!validId(value.contact_id) || !boundedText(value.title, 200) || !value.title.trim() || !day(value.due_date)) fail(400, "Invalid reminder.");
  } else if (collection === "canvases") {
    if (!boundedText(value.title, 300) || !value.title.trim() || !Array.isArray(value.nodes) || value.nodes.length > 300) fail(400, "Invalid canvas.");
  } else if (collection === "holiday_messages") {
    if (!validId(value.contact_id) || !boundedText(value.content, 10_000) || !["Azerbaijani", "English", "Russian"].includes(value.language)) fail(400, "Invalid draft.");
    if (value.status === "sent" && (!previous || value.content !== previous.content)) fail(400, "Confirm the exact final message before marking it sent.");
  } else if (collection === "contact_links") {
    if (!validId(value.contact_a) || !validId(value.contact_b) || value.contact_a === value.contact_b || (value.note !== undefined && !boundedText(value.note, 10_000))) fail(400, "Invalid connection.");
  }
}

function cleanNext(collection, incoming, previous) {
  if (!object(incoming) || Object.keys(incoming).some(key => ["revision", "updated_by", "updated_at", "photo_url", "pending_sync"].includes(key))) fail(400, "Managed record fields cannot be supplied.");
  if (Object.keys(incoming).some(key => !EDITABLE[collection]?.has(key))) fail(400, "Unsupported record field.");
  if (collection === "contacts") {
    for (const key of CONTACT_TEXT) {
      if (incoming[key] !== undefined && !boundedText(incoming[key], key === "notes" ? 100_000 : 10_000)) fail(400, "Invalid contact text.");
    }
    for (const key of CONTACT_LISTS) {
      if (incoming[key] !== undefined && (!Array.isArray(incoming[key]) || incoming[key].length > 100 || incoming[key].some(value => !boundedText(value, 200)))) fail(400, "Invalid contact list.");
    }
    for (const [key, field] of [["emails", "address"], ["phones", "number"]]) {
      if (incoming[key] !== undefined && (!Array.isArray(incoming[key]) || incoming[key].length > 50 || incoming[key].some(value => !object(value) || !boundedText(value[field], 300) || (value.label !== undefined && !boundedText(value.label, 100))))) fail(400, "Invalid contact channel.");
    }
    if (incoming.birthday && !day(incoming.birthday) && !(typeof incoming.birthday === "string" && /^--\d{2}-\d{2}$/.test(incoming.birthday) && day(`2000-${incoming.birthday.slice(2)}`))) fail(400, "Invalid birthday.");
  }
  if (collection === "canvases" && previous === null && (incoming.nodes !== undefined && (!Array.isArray(incoming.nodes) || incoming.nodes.length))) fail(400, "New canvases start empty.");
  if (collection === "followup_actions") {
    if (previous && incoming.contact_id !== undefined && incoming.contact_id !== previous.contact_id) fail(400, "Reminder contact cannot change.");
    if (incoming.status !== undefined && !["open", "done", "dismissed"].includes(incoming.status)) fail(400, "Invalid reminder status.");
    if (incoming.completed_at !== undefined && incoming.completed_at !== null && !boundedText(incoming.completed_at, 40)) fail(400, "Invalid completion time.");
    if (incoming.completed_on !== undefined && incoming.completed_on !== null && !day(incoming.completed_on)) fail(400, "Invalid completion date.");
  }
  if (collection === "holiday_messages" && previous && Object.hasOwn(incoming, "id") && incoming.id !== previous.id) fail(400, "Draft ID cannot change.");
  const next = { ...(previous ?? {}), ...incoming };
  for (const key of ["revision", "updated_by", "updated_at"]) delete next[key];
  validateValue(collection, next, previous);
  return next;
}

function validateRequest(input) {
  if (!object(input) || JSON.stringify(input).length > MAX_JSON) fail(400, "Invalid request.");
  if (!CHAT.test(input.chat ?? "")) fail(403, "Chat identity is not allowed.");
  if (!["commit", "inspect"].includes(input.action) && (typeof input.collection !== "string" || !Object.hasOwn(AGENT_COLLECTIONS, input.collection))) fail(404, "Collection is unavailable.");
  if (input.id !== undefined && !validId(input.id)) fail(400, "Invalid record ID.");
}

export function createAgentOperations(firestore, { ownerEmail, allowedChats = [], now = () => Date.now(), uuid = randomUUID } = {}) {
  if (!validId(ownerEmail) || !ownerEmail.includes("@")) throw new Error("Owner email is required for agent operations.");
  const chats = new Set(allowedChats);

  async function owner() {
    const member = await firestore.collection("members").doc(ownerEmail).get();
    if (!member.exists || member.data()?.active !== true || member.data()?.role_id !== "owner") fail(403, "Owner access is unavailable.");
  }

  async function cleanup() {
    const page = await firestore.collection("agent_operations").where("expires_at", "<=", new Date(now()).toISOString()).limit(200).get();
    if (!page.docs.length) return 0;
    const batch = firestore.batch();
    for (const doc of page.docs) batch.delete(doc.ref);
    await batch.commit();
    return page.docs.length;
  }

  async function execute(input) {
    validateRequest(input);
    if (!chats.has(input.chat) && !(input.chat.startsWith("web:cg_") && chats.has("web:cg_*"))) fail(403, "Chat identity is not allowed.");
    await owner();
    const { collection, chat } = input;
    const col = ["commit", "inspect"].includes(input.action) ? null : firestore.collection(collection);
    if (input.action === "inspect") {
      if (!validId(input.operation_id)) fail(400, "Invalid operation ID.");
      const snapshot = await firestore.collection("agent_operations").doc(input.operation_id).get();
      if (!snapshot.exists) fail(404, "Approval request was not found.");
      const op = snapshot.data();
      if (op.chat !== chat) fail(403, "Approval belongs to another chat.");
      if (!Object.hasOwn(WRITES, op.collection) || !WRITES[op.collection][op.kind] || !validId(op.record_id)) fail(403, "Approval is invalid.");
      if (op.state !== "pending" || Date.parse(op.expires_at) <= now()) fail(409, "Approval expired. Prepare the action again.");
      const current = await firestore.collection(op.collection).doc(op.record_id).get();
      if (op.kind === "create" ? current.exists : !current.exists || Number(current.data()?.revision ?? 0) !== op.expected_revision) fail(409, "Record changed. Prepare the action again.");
      return { preview: { kind: op.kind, collection: op.collection, id: op.record_id, before: current.exists ? current.data() : null, after: op.value }, expires_at: op.expires_at };
    }
    if (input.action === "get") {
      if (!input.id) fail(400, "Record ID is required.");
      const snapshot = await col.doc(input.id).get();
      return { record: snapshot.exists ? { ...snapshot.data(), id: snapshot.id } : null };
    }
    if (input.action === "list") {
      const limit = input.limit ?? 30;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (input.after !== undefined && !validId(input.after))) fail(400, "Invalid page.");
      let query = col.orderBy("__name__").limit(limit + 1);
      if (input.after) query = query.startAfter(input.after);
      const page = await query.get();
      const docs = page.docs.slice(0, limit);
      return { records: docs.map(snapshot => ({ ...snapshot.data(), id: snapshot.id })), next: page.docs.length > limit ? docs.at(-1).id : null };
    }
    if (input.action === "prepare") {
      if (!Object.hasOwn(WRITES, collection) || !["create", "update", "delete"].includes(input.kind) || !WRITES[collection][input.kind]) fail(403, "This action is unavailable in chat.");
      const id = input.id || (input.kind === "create" ? uuid() : null);
      if (!validId(id) || (input.value?.id !== undefined && input.value.id !== id)) fail(400, "Record ID mismatch.");
      const snapshot = await col.doc(id).get();
      if (input.kind === "create" ? snapshot.exists : !snapshot.exists) fail(409, "Record state changed. Review it again.");
      const previous = snapshot.exists ? snapshot.data() : null;
      const revision = Number(previous?.revision ?? 0);
      if (input.kind !== "create" && input.expected_revision !== revision) fail(409, "Record changed. Review the newer version.");
      const next = input.kind === "delete" ? null : cleanNext(collection, input.value, previous);
      if (collection === "contacts" && input.kind === "create") next.sort_order ??= now();
      if (collection === "canvases" && input.kind === "create") next.created_at ??= new Date(now()).toISOString();
      if (collection === "holiday_messages" && input.kind === "update" && Object.hasOwn(input.value, "status")) {
        if (!["generated", "sent", "skipped"].includes(next.status)) fail(400, "Invalid draft status.");
        next.sent_at = next.status === "sent" ? new Date(now()).toISOString() : null;
      }
      if (next && ["followup_actions", "holiday_messages"].includes(collection)) {
        const contact = await firestore.collection("contacts").doc(next.contact_id).get();
        if (!contact.exists) fail(409, "Contact no longer exists.");
      }
      const operationId = uuid();
      const createdAt = now();
      await firestore.collection("agent_operations").doc(operationId).create({
        id: operationId, state: "pending", chat, collection, kind: input.kind, record_id: id,
        expected_revision: revision, value: next,
        expires_at: new Date(createdAt + APPROVAL_MS).toISOString(), created_at: new Date(createdAt).toISOString(),
      });
      return { operation_id: operationId, expires_at: new Date(createdAt + APPROVAL_MS).toISOString(),
        preview: { kind: input.kind, collection, id, before: previous, after: next } };
    }
    if (input.action === "commit") {
      if (!validId(input.operation_id)) fail(400, "Invalid operation ID.");
      const opRef = firestore.collection("agent_operations").doc(input.operation_id);
      return firestore.runTransaction(async tx => {
        const opSnap = await tx.get(opRef);
        if (!opSnap.exists) fail(404, "Approval request was not found.");
        const op = opSnap.data();
        if (op.chat !== chat || !Object.hasOwn(WRITES, op.collection) || !WRITES[op.collection][op.kind]) fail(403, "Approval belongs to another chat.");
        if (op.state === "done") return { ok: true, id: op.record_id, already_applied: true };
        if (op.state !== "pending" || Date.parse(op.expires_at) <= now()) fail(409, "Approval expired. Prepare the action again.");
        const ref = firestore.collection(op.collection).doc(op.record_id);
        const snapshot = await tx.get(ref);
        if (op.kind === "create" ? snapshot.exists : !snapshot.exists || Number(snapshot.data()?.revision ?? 0) !== op.expected_revision) fail(409, "Record changed. Prepare the action again.");
        if (op.value && ["followup_actions", "holiday_messages"].includes(op.collection)) {
          const contact = await tx.get(firestore.collection("contacts").doc(op.value.contact_id));
          if (!contact.exists) fail(409, "Contact no longer exists.");
        }
        if (op.kind === "delete") tx.delete(ref);
        else {
          validateValue(op.collection, op.value, snapshot.exists ? snapshot.data() : null);
          tx.set(ref, { ...op.value, id: op.record_id, revision: op.expected_revision + 1, updated_at: new Date(now()).toISOString(), updated_by: "hermes-agent" });
        }
        tx.update(opRef, { state: "done", completed_at: new Date(now()).toISOString() });
        return { ok: true, id: op.record_id, already_applied: false };
      });
    }
    fail(400, "Unknown action.");
  }
  return { execute, cleanup };
}
