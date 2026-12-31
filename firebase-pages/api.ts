import { validDate, occurrenceId, todayInBaku } from "../app/calendar-model";
import { cleanTitle, newIdeaId, renamedAliases, titleKey, validateIdea, type Idea } from "../app/ideas-model";
import { meetingListSchedule } from "../app/meeting-lists-model";
import { validateKanban } from "../app/canvas-kanban";
import { HEALTH_MAX_PROFILES, canonical, healthApiMonth, healthDayField, healthMonthId, healthProfileInput, isHealthDayField, isHealthProfileId, readHealthDay, sortHealthProfiles, validHealthDate, validateDay, validateProfile, type HealthProfile } from "../app/health-model";
import { doc, getDoc, getDocs, collection, query, where, onSnapshot, runTransaction, setDoc, writeBatch } from "firebase/firestore";
import { isTrustedDevice, requireFirebase, secureSignOut } from "./firebase";
import { requireFirebaseStorage } from "./firebase";
import { deleteObject, getBlob, ref, uploadBytes } from "firebase/storage";
import permissionModules from "./permission-catalog.json";
import { overlay, queueDelete, queuePut, syncPending } from "./offline";
import { isFirestoreQuotaExceeded } from "./quota.mjs";
import { hermesChatFetch, hermesOsintFetch, hermesRequest } from "./hermes-api";
import { deleteLocalRecording, deleteLocalRecordingsForMeeting, getLocalRecording, listLocalRecordings, saveLocalRecording } from "./recording-store";
import { timelineRoute } from "../scripts/contact-timeline.mjs";

// This adapter normalizes heterogeneous Firestore documents at each route boundary.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
type Item = Json & { id: string; revision?: number };
const originalFetch = window.fetch.bind(window);
const knownRevisions = new Map<string, number>();
const live = new Map<string, { rows: Item[]; ready: Promise<void>; stop: () => void }>();
const cacheKey = (name: string, id: string) => `${name}/${id}`;
const networkFailure = (error: unknown) => !navigator.onLine || (typeof error === "object" && error !== null && "code" in error && ["unavailable", "deadline-exceeded", "cancelled"].includes(String(error.code)));
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const errorResponse = (error: unknown) => isFirestoreQuotaExceeded(error)
  ? response({ error: "Shared database quota is exhausted. Keep your edits open and try again after the daily reset at midnight Pacific Time. On a trusted device, enable offline access in Settings → Account to queue future edits." }, 429)
  : response({ error: error instanceof Error ? error.message : "Request failed" }, 400);
const cleanId = (value: string) => {
  if (!value || value.length > 200 || value.includes("/") || value === "." || value === "..") throw new Error("Invalid record ID.");
  return value;
};
const recordingTypes = new Map([["audio/webm", ".webm"], ["audio/mp4", ".m4a"], ["audio/ogg", ".ogg"]]);
const localRecordingUid = () => {
  const { auth } = requireFirebase();
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("Sign in before saving a recording.");
  return uid;
};
const localRecordingItem = (item: Item): Item => ({ ...item, storage_backend: "device", pending_sync: true });
const sha256 = async (blob: Blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((value) => value.toString(16).padStart(2, "0")).join("");
const validRecordingMagic = async (blob: Blob, mime: string) => {
  const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  return mime === "audio/webm" ? bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3
    : mime === "audio/ogg" ? new TextDecoder().decode(bytes.slice(0, 4)) === "OggS"
    : mime === "audio/mp4" && bytes.length >= 8 && new TextDecoder().decode(bytes.slice(4, 8)) === "ftyp";
};
const nextMessageSequence = () => {
  const values = crypto.getRandomValues(new Uint32Array(2));
  return (values[0] & 0x1fffff) * 0x100000000 + values[1];
};
const saveGeneratedMessage = async (message: Json) => {
  const sequence = nextMessageSequence();
  const created_at = new Date().toISOString();
  return put("holiday_messages", { ...message, id: String(sequence), sequence, created_at }, true);
};
const parse = (options?: RequestInit): Json => {
  const body = JSON.parse(String(options?.body ?? "{}"));
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Invalid request body.");
  return body;
};
const online = () => { if (!navigator.onLine) throw new Error("Connect to the internet for this action."); };
const readAll = async (name: string, eventType?: string): Promise<Item[]> => {
  const liveKey = eventType ? `${name}:${eventType}` : name;
  const { db } = requireFirebase();
  let entry = live.get(liveKey);
  if (!entry) {
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    let initial = true;
    const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
    entry = { rows: [], ready, stop: () => {} };
    live.set(liveKey, entry);
    const current = entry;
    current.stop = onSnapshot(eventType ? query(collection(db, name), where("event_type", "==", eventType)) : collection(db, name), (snapshot) => {
      current.rows = snapshot.docs.map((item) => ({ ...item.data(), id: item.id })) as Item[];
      current.rows.forEach((item) => knownRevisions.set(cacheKey(name, item.id), Number(item.revision ?? 0)));
      if (initial) { initial = false; resolveReady(); }
      else window.dispatchEvent(new Event(name === "contacts" || name === "photo_chunks" ? "contactgraph:sync" : `contactgraph:collection:${name}`));
    }, (cause) => { live.delete(liveKey); rejectReady(cause); });
  }
  await entry.ready;
  const rows = entry.rows.map((item) => ({ ...item }));
  if (name === "contacts") rows.sort((a, b) => Number(a.sort_order ?? Number.MAX_SAFE_INTEGER) - Number(b.sort_order ?? Number.MAX_SAFE_INTEGER) || String(a.name).localeCompare(String(b.name)));
  return rows;
};
const readOne = async (name: string, id: string): Promise<Item | null> => {
  const { db } = requireFirebase();
  const snapshot = await getDoc(doc(db, name, cleanId(id)));
  if (!snapshot.exists()) return null;
  const item = { ...snapshot.data(), id: snapshot.id } as Item;
  knownRevisions.set(cacheKey(name, item.id), Number(item.revision ?? 0));
  return item;
};
const put = async (name: string, item: Item, create: boolean) => {
  if (!navigator.onLine) return queuePut(name, item);
  const { db, auth } = requireFirebase();
  const id = cleanId(String(item.id));
  const ref = doc(db, name, id);
  let saved: Item;
  try { saved = await runTransaction(db, async (tx) => {
    const previous = await tx.get(ref);
    if (create && previous.exists()) throw new Error("This record already exists. Refresh the list.");
    if (!create && !previous.exists()) throw new Error("This record was deleted on another device. Refresh the list.");
    const prior = previous.data();
    if (!create && Number(item.revision ?? 0) !== Number(prior?.revision ?? 0)) throw new Error("This record changed on another device. Copy your edits, refresh, and review the newer version.");
    const { photo_url: _photoUrl, ...persisted } = item;
    const next = { ...persisted, id, revision: Number(prior?.revision ?? 0) + 1, updated_at: new Date().toISOString(), updated_by: auth.currentUser?.uid ?? "" };
    tx.set(ref, next);
    return _photoUrl ? { ...next, photo_url: _photoUrl } : next;
  }); } catch (error) {
    if (networkFailure(error)) return queuePut(name, item);
    if (isFirestoreQuotaExceeded(error) && isTrustedDevice()) return queuePut(name, item);
    throw error;
  }
  knownRevisions.set(cacheKey(name, id), Number(saved.revision));
  return saved;
};
const remove = async (name: string, id: string) => {
  const { db } = requireFirebase();
  id = cleanId(id);
  const expected = knownRevisions.get(cacheKey(name, id));
  if (!navigator.onLine) { if (expected === undefined) throw new Error("Open this record online before deleting it offline."); await queueDelete(name, id, expected); return; }
  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, name, id);
      const snapshot = await tx.get(ref);
      if (!snapshot.exists()) return;
      if (expected !== undefined && Number(snapshot.data().revision ?? 0) !== expected) throw new Error("This record changed on another device. Refresh before deleting.");
      tx.delete(ref);
    });
    knownRevisions.delete(cacheKey(name, id));
  } catch (error) { if (networkFailure(error) && expected !== undefined) { await queueDelete(name, id, expected); return; } throw error; }
};
const readRows = async (name: string) => overlay(name, await readAll(name));
const currentPermissions = async () => {
  const { auth } = requireFirebase();
  const email = auth.currentUser?.email?.toLowerCase();
  if (!email) return [] as string[];
  const member = await readOne("members", email);
  if (!member?.active || typeof member.role_id !== "string") return [] as string[];
  if (member.role_id === "owner") return ["*"];
  const role = await readOne("roles", member.role_id);
  return Array.isArray(role?.permissions) ? role.permissions.filter((permission): permission is string => typeof permission === "string") : [];
};
const todayBaku = () => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baku", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts().map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};
const addDays = (date: string, count: number) => new Date(Date.parse(`${date}T12:00:00Z`) + count * 86400000).toISOString().slice(0, 10);
async function followupsView() {
  const [contacts, meetings, actions, settings, listMembers] = await Promise.all([readRows("contacts"), readRows("meetings"), readRows("followup_actions"), readRows("followup_settings"), readRows("meeting_list_members")]);
  const byId = new Map(contacts.map((item) => [item.id, item]));
  const lastMeetings = new Map<string, Item>();
  for (const item of meetings.sort((a, b) => String(b.date).localeCompare(String(a.date)))) for (const id of (item.contact_ids ?? [item.contact_id])) if (!lastMeetings.has(id)) lastMeetings.set(id, item);
  const today = todayBaku();
  const weekday = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const weekEnd = addDays(today, 6 - weekday);
  const settingsById = Object.fromEntries(settings.map((item) => [item.id, item]));
  const active = actions.filter((item) => item.status !== "done" && !item.completed_at).map((item) => ({ ...item, contact: byId.get(item.contact_id), last_meeting: lastMeetings.get(item.contact_id) ?? null })).filter((item) => item.contact);
  const openContacts = new Set(active.map((item: Json) => item.contact_id));
  const completed = new Map<string, string>();
  for (const item of actions) if (item.status === "done" || item.completed_at) {
    const date = String(item.completed_on || item.completed_at || "").slice(0, 10);
    if (date > (completed.get(item.contact_id) || "")) completed.set(item.contact_id, date);
  }
  const suggestions = [] as Json[];
  for (const contact of contacts) {
    if (!contact.labels?.includes("Net") || openContacts.has(contact.id) || listMembers.some((item) => item.contact_id === contact.id)) continue;
    const lastMeeting = lastMeetings.get(contact.id);
    const lastActivity = [String(lastMeeting?.date ?? ""), completed.get(contact.id) || ""].sort().at(-1) || "";
    if (!lastActivity) continue;
    const setting = settingsById[contact.id] || {};
    if (setting.dismissed_activity_on && lastActivity <= setting.dismissed_activity_on) continue;
    if (setting.snoozed_until && setting.snoozed_until > today) continue;
    const cadence = Number(setting.cadence_days || 30);
    const due = [addDays(lastActivity, cadence), setting.snoozed_until || ""].sort().at(-1)!;
    if (due <= weekEnd) suggestions.push({ contact_id: contact.id, contact, due_date: due, last_activity: lastActivity, cadence_days: cadence, last_meeting: lastMeeting ?? null });
  }
  suggestions.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.contact.name.localeCompare(b.contact.name));
  return { today, week_end: weekEnd, actions: active, suggestions, settings: settingsById };
}
const meetingListMemberId = async (listId: string, contactId: string) => {
  cleanId(listId); cleanId(contactId);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${listId}\n${contactId}`)));
  return "mlm-" + [...digest].map((value) => value.toString(16).padStart(2, "0")).join("").slice(0, 40);
};
async function meetingListsView() {
  const [lists, members, contacts, meetings] = await Promise.all([readRows("meeting_lists"), readRows("meeting_list_members"), readRows("contacts"), readRows("meetings")]);
  const today = todayBaku();
  const listById = new Map(lists.map((item) => [item.id, item]));
  const contactById = new Map(contacts.map((item) => [item.id, item]));
  const lastMeetings = new Map<string, Item>();
  for (const item of meetings.filter((meeting) => validDate(meeting.date) && meeting.date <= today).sort((a, b) => String(b.date).localeCompare(String(a.date)))) {
    for (const id of item.contact_ids ?? [item.contact_id]) if (!lastMeetings.has(id)) lastMeetings.set(id, item);
  }
  const output = members.flatMap((item) => {
    const list = listById.get(item.list_id), contact = contactById.get(item.contact_id);
    if (!list || !contact) return [];
    const meeting = lastMeetings.get(item.contact_id);
    const schedule = meetingListSchedule({ cadence_days: item.cadence_days, joined_on: item.joined_on,
      last_contact_on: item.last_contact_on, snoozed_until: item.snoozed_until }, Number(list.cadence_days), meeting?.date, today);
    return [{ ...item, ...schedule, last_meeting: meeting ?? null, contact }];
  }).sort((a, b) => a.due_date.localeCompare(b.due_date) || String(a.contact.name).localeCompare(String(b.contact.name)));
  return { today, lists: lists.sort((a, b) => String(a.name).localeCompare(String(b.name))), members: output };
}
const listPayloadKeys = (body: Json, keys: string[]) => {
  if (Object.keys(body).some((key) => !keys.includes(key))) throw new Error("Meeting-list request contains unsupported fields.");
};
async function mutateMeetingList(body: Json) {
  const cadence = (value: unknown, optional = false) => {
    if (optional && value == null) return null;
    if (!Number.isInteger(value) || Number(value) < 7 || Number(value) > 365) throw new Error("Choose a cadence from 7 to 365 days.");
    return Number(value);
  };
  if (body.type === "create-list") {
    listPayloadKeys(body, ["type", "name", "cadence_days"]);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const lists = await readRows("meeting_lists");
    if (!name || name.length > 80 || lists.length >= 100 || lists.some((item) => String(item.name).toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error("Enter a unique list name of up to 80 characters.");
    const id = crypto.randomUUID();
    await put("meeting_lists", { id, name, cadence_days: cadence(body.cadence_days) }, true);
    return { id, created: true };
  }
  if (body.type === "update-list") {
    listPayloadKeys(body, ["type", "id", "name", "cadence_days"]);
    const prior = await readOne("meeting_lists", cleanId(body.id));
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!prior || !name || name.length > 80 || (await readRows("meeting_lists")).some((item) => item.id !== prior.id && String(item.name).toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error("Choose a valid, unique meeting list.");
    await put("meeting_lists", { ...prior, name, cadence_days: cadence(body.cadence_days) }, false); return { id: prior.id, updated: true };
  }
  if (body.type === "delete-list") {
    listPayloadKeys(body, ["type", "id"]); const id = cleanId(body.id);
    if (!await readOne("meeting_lists", id)) throw new Error("Choose a valid meeting list.");
    for (const member of (await readRows("meeting_list_members")).filter((item) => item.list_id === id)) await remove("meeting_list_members", member.id);
    await remove("meeting_lists", id); return { id, deleted: true };
  }
  if (body.type === "add-members") {
    listPayloadKeys(body, ["type", "list_id", "contact_ids"]); const listId = cleanId(body.list_id);
    if (!await readOne("meeting_lists", listId) || !Array.isArray(body.contact_ids) || body.contact_ids.length < 1 || body.contact_ids.length > 100) throw new Error("Choose a valid list and 1 to 100 people.");
    const contacts = new Set((await readRows("contacts")).map((item) => item.id));
    const members = await readRows("meeting_list_members"); let added = 0;
    const contactIds = [...new Set(body.contact_ids as string[])];
    for (const contactId of contactIds) {
      cleanId(contactId);
      if (!contacts.has(contactId)) throw new Error("Contact not found.");
      if (members.filter((item) => item.contact_id === contactId).length >= 50) throw new Error("Meeting-list membership limit reached.");
    }
    const newIds = contactIds.filter((contactId) => !members.some((item) => item.list_id === listId && item.contact_id === contactId));
    if (members.filter((item) => item.list_id === listId).length + newIds.length > 400) throw new Error("Meeting-list membership limit reached.");
    for (const contactId of newIds) {
      await put("meeting_list_members", { id: await meetingListMemberId(listId, contactId), list_id: listId, contact_id: contactId,
        cadence_days: null, snoozed_until: null, last_contact_on: null, joined_on: todayBaku() }, true); added++;
    }
    return { list_id: listId, added };
  }
  if (body.type === "update-member") {
    listPayloadKeys(body, ["type", "id", "cadence_days", "snoozed_until"]); const prior = await readOne("meeting_list_members", cleanId(body.id));
    if (!prior || (body.snoozed_until != null && (!validDate(body.snoozed_until) || body.snoozed_until <= todayBaku()))) throw new Error("Choose a valid member and future snooze date.");
    await put("meeting_list_members", { ...prior, cadence_days: cadence(body.cadence_days, true), snoozed_until: body.snoozed_until ?? null }, false); return { id: prior.id, updated: true };
  }
  if (body.type === "delete-member") {
    listPayloadKeys(body, ["type", "id"]); const id = cleanId(body.id);
    if (!await readOne("meeting_list_members", id)) throw new Error("Meeting-list member not found.");
    await remove("meeting_list_members", id); return { id, deleted: true };
  }
  if (body.type === "mark-met") {
    listPayloadKeys(body, ["type", "contact_id"]); const contactId = cleanId(body.contact_id);
    if (!await readOne("contacts", contactId)) throw new Error("Contact not found.");
    const matches = (await readRows("meeting_list_members")).filter((item) => item.contact_id === contactId);
    if (!matches.length) throw new Error("This person is not on a meeting list.");
    for (const item of matches) await put("meeting_list_members", { ...item, last_contact_on: todayBaku(), snoozed_until: null }, false);
    return { contact_id: contactId, updated: matches.length };
  }
  throw new Error("Unknown meeting-list action.");
}
// Private health log (B-104). One document per person per month; days are fields d01..d31.
const healthKeys = (body: Json, keys: string[]) => {
  if (Object.keys(body).some((key) => !keys.includes(key))) throw new Error("Health request contains unsupported fields.");
};
const healthProfiles = async () => sortHealthProfiles((await readRows("health_profiles")).flatMap((item) => {
  try { return [validateProfile(healthProfileInput(item), item.id)]; } catch { return []; }
}));
async function healthView() {
  const [profiles, months] = await Promise.all([healthProfiles(), readRows("health_months")]);
  const ids = new Set(profiles.map((item) => item.id));
  return { today: todayBaku(), profiles, months: months.flatMap((item) => {
    try { const month = healthApiMonth(item); return ids.has(month.profile_id) && Object.keys(month.days).length ? [month] : []; } catch { return []; }
  }) };
}
const healthMonthRecord = (prior: Json | null, id: string, profileId: string, month: string, field: string, entry: Json | null) => {
  const next: Json = { id, profile_id: profileId, month };
  for (const [key, value] of Object.entries(prior ?? {})) if (isHealthDayField(key)) next[key] = value;
  if (entry) next[field] = entry; else delete next[field];
  return Object.keys(next).some(isHealthDayField) ? next : null;
};
async function saveHealthDay(body: Json) {
  healthKeys(body, ["type", "profile_id", "date", "entry", "expected"]);
  const profileId = body.profile_id;
  if (!isHealthProfileId(profileId) || !(await healthProfiles()).some((item) => item.id === profileId)) throw new Error("Choose a valid person.");
  const date = body.date;
  if (!validHealthDate(date) || date < "1990-01-01" || date > addDays(todayBaku(), 1)) throw new Error("Choose a day from 1990 to today.");
  const expected = body.expected == null ? null : validateDay(body.expected);
  const entry = body.entry == null ? null : validateDay(body.entry);
  const month = date.slice(0, 7), id = healthMonthId(profileId, month), field = healthDayField(date);
  const stale = () => new Error("This day changed on another device. Refresh and try again.");
  if (navigator.onLine) {
    const { db, auth } = requireFirebase();
    const ref = doc(db, "health_months", id);
    try {
      const saved = await runTransaction(db, async (tx) => {
        const snapshot = await tx.get(ref);
        const prior = snapshot.exists() ? snapshot.data() : null;
        if (canonical(readHealthDay(prior?.[field])) !== canonical(expected)) throw stale();
        const next = healthMonthRecord(prior, id, profileId, month, field, entry);
        if (!next) { if (snapshot.exists()) tx.delete(ref); return null; }
        const record = { ...next, revision: Number(prior?.revision ?? 0) + 1, updated_at: new Date().toISOString(), updated_by: auth.currentUser?.uid ?? "" };
        tx.set(ref, record);
        return record;
      });
      if (saved) knownRevisions.set(cacheKey("health_months", id), Number(saved.revision)); else knownRevisions.delete(cacheKey("health_months", id));
      return { month: saved ? healthApiMonth(saved) : null, id };
    } catch (error) {
      if (!networkFailure(error) && !(isFirestoreQuotaExceeded(error) && isTrustedDevice())) throw error;
    }
  }
  // Offline (trusted devices only): queue the whole month; the outbox replays it with a revision check.
  const prior = (await readRows("health_months")).find((item) => item.id === id) ?? null;
  if (canonical(readHealthDay(prior?.[field])) !== canonical(expected)) throw stale();
  const next = healthMonthRecord(prior, id, profileId, month, field, entry);
  if (!next) {
    if (prior) await queueDelete("health_months", id, knownRevisions.get(cacheKey("health_months", id)) ?? 0);
    return { month: null, id, pending: true };
  }
  const local = await queuePut("health_months", { ...next, revision: Number(prior?.revision ?? 0) });
  return { month: healthApiMonth(local), id, pending: true };
}
async function mutateHealth(body: Json) {
  if (body.type === "save-day") return saveHealthDay(body);
  if (body.type === "create-profile") {
    healthKeys(body, ["type", "profile"]);
    const value = healthProfileInput(body.profile);
    if ("id" in value) throw new Error("Invalid health profile.");
    const profiles = await healthProfiles();
    if (profiles.length >= HEALTH_MAX_PROFILES) throw new Error(`You can track at most ${HEALTH_MAX_PROFILES} people.`);
    const id = value.kind === "self" ? "self" : crypto.randomUUID();
    if (profiles.some((item) => item.id === id)) throw new Error("Your own health log already exists. Refresh first.");
    const profile = validateProfile({ ...value, created_on: todayBaku() }, id);
    await put("health_profiles", { ...profile }, true);
    return { profile };
  }
  if (body.type === "update-profile") {
    healthKeys(body, ["type", "profile"]);
    const value = healthProfileInput(body.profile);
    const prior = typeof value.id === "string" ? (await readRows("health_profiles")).find((item) => item.id === value.id) : undefined;
    if (!prior) throw new Error("Choose a valid person.");
    if (value.kind !== prior.kind) throw new Error("A tracked person's type cannot change.");
    const profile: HealthProfile = validateProfile({ ...value, created_on: prior.created_on }, prior.id);
    await put("health_profiles", { ...profile, revision: prior.revision }, false);
    return { profile };
  }
  if (body.type === "delete-profile") {
    healthKeys(body, ["type", "id"]);
    online();
    const prior = (await healthProfiles()).find((item) => item.id === body.id);
    if (!prior) throw new Error("Choose a valid person.");
    if (prior.kind === "self") throw new Error("Your own health log cannot be deleted here.");
    const { db } = requireFirebase();
    const months = (await readAll("health_months")).filter((item) => item.profile_id === prior.id);
    for (let start = 0; start < months.length; start += 400) {
      const batch = writeBatch(db);
      for (const item of months.slice(start, start + 400)) batch.delete(doc(db, "health_months", cleanId(item.id)));
      await batch.commit();
    }
    await remove("health_profiles", prior.id);
    return { id: prior.id, deleted: true };
  }
  throw new Error("Unknown health action.");
}
const refreshContacts = () => window.dispatchEvent(new Event("contactgraph:sync"));
async function batchContacts(ids: string[], transform: (item: Item) => Item | null) {
  online();
  if (!ids.length || ids.length > 5000 || ids.some((id) => typeof id !== "string")) throw new Error("Choose 1 to 5000 contacts.");
  const { db, auth } = requireFirebase();
  const unique = [...new Set(ids.map(cleanId))];
  let changed = 0;
  for (let offset = 0; offset < unique.length; offset += 4) {
    const refs = unique.slice(offset, offset + 4).map((id) => doc(db, "contacts", id));
    changed += await runTransaction(db, async (tx) => {
      const selected = await Promise.all(refs.map((ref) => tx.get(ref)));
      let writes = 0;
      for (let index = 0; index < selected.length; index++) {
        const snapshot = selected[index];
        if (!snapshot.exists()) continue;
        const item = { ...snapshot.data(), id: snapshot.id } as Item;
        const next = transform(item);
        if (next === item) continue;
        if (!next) tx.delete(refs[index]);
        else {
          const { photo_url: _photoUrl, pending_sync: _pending, ...persisted } = next;
          tx.set(refs[index], { ...persisted, revision: Number(item.revision ?? 0) + 1, updated_at: new Date().toISOString(), updated_by: auth.currentUser?.uid ?? "" });
        }
        writes++;
      }
      return writes;
    });
  }
  refreshContacts();
  return changed;
}
// Birthday outcomes embed the contact ID and birthday, so they are removed with the contact.
async function birthdayStates(contactIds: string[]): Promise<Item[]> {
  const { db } = requireFirebase();
  const snapshots = await Promise.all(contactIds.map((id) => getDocs(query(collection(db, "calendar_occurrence_states"), where("event_type", "==", "birthday"), where("source_id", "==", id)))));
  return snapshots.flatMap((snapshot) => snapshot.docs.map((item) => ({ ...item.data(), id: item.id }) as Item));
}
// Connections: one mutual record per pair. The ID matches scripts/contact_links.py link_id.
const LINK_CONTACT = /^[A-Za-z0-9_-]{1,200}$/;
const LINK_NOTE_LIMIT = 500;
const linkPair = (first: string, second: string): [string, string] => {
  if (!LINK_CONTACT.test(first) || !LINK_CONTACT.test(second)) throw new Error("Invalid contact.");
  if (first === second) throw new Error("A contact cannot be connected to itself.");
  return first < second ? [first, second] : [second, first];
};
async function linkId(first: string, second: string) {
  const [a, b] = linkPair(first, second);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${a}\n${b}`)));
  return "cl-" + [...digest].map((value) => value.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
const linkNote = (value: unknown) => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.includes("\u0000")) throw new Error("Invalid connection note.");
  const note = value.trim();
  if (note.length > LINK_NOTE_LIMIT) throw new Error(`Connection notes are limited to ${LINK_NOTE_LIMIT} characters.`);
  return note;
};
const joinNotes = (first: string, second: string) => !second || second === first ? first : !first ? second : `${first}; ${second}`.slice(0, LINK_NOTE_LIMIT);
// Scoped queries, so deleting or merging a contact does not need the whole collection.
async function linksOf(contactIds: string[]): Promise<Item[]> {
  const { db } = requireFirebase();
  const snapshots = await Promise.all(contactIds.flatMap((id) => ["contact_a", "contact_b"].map((field) => getDocs(query(collection(db, "contact_links"), where(field, "==", id))))));
  const rows = new Map<string, Item>();
  for (const snapshot of snapshots) for (const item of snapshot.docs) rows.set(item.id, { ...item.data(), id: item.id } as Item);
  return [...rows.values()].sort((a, b) => a.id.localeCompare(b.id));
}
async function createLinks(body: Json) {
  const contactId = body.contact_id;
  const others = body.contact_ids;
  if (typeof contactId !== "string" || !Array.isArray(others) || !others.length || others.length > 100 || others.some((id) => typeof id !== "string")) throw new Error("Choose 1 to 100 people to connect.");
  if (others.includes(contactId)) throw new Error("A contact cannot be connected to itself.");
  const note = linkNote(body.note);
  const existing = new Set((await readRows("contact_links")).map((item) => item.id));
  const links: Item[] = [];
  let skipped = 0;
  for (const other of [...new Set(others as string[])]) {
    const [contact_a, contact_b] = linkPair(contactId, other);
    const id = await linkId(contact_a, contact_b);
    if (existing.has(id)) { skipped++; continue; }
    links.push(await put("contact_links", { id, contact_a, contact_b, note }, true) as Item);
    existing.add(id);
  }
  return { links, skipped };
}
// Ideas (B-115): validated by the shared model; a rename keeps the old title as an alias so links still resolve.
const holdsAll = (permissions: string[], ...keys: string[]) => keys.every((key) => permissions.includes("*") || permissions.includes(key));
async function saveIdea(body: Json, id: string | null): Promise<Json> {
  const ideas = await readRows("ideas");
  const existing = id ? ideas.find((item) => item.id === id) : undefined;
  if (id && !existing) throw new Error("This idea was deleted on another device. Refresh the list.");
  if (id && body.id !== undefined && body.id !== id) throw new Error("Idea ID does not match.");
  const title = cleanTitle(body.title);
  if (ideas.some((item) => item.id !== id && titleKey(String(item.title ?? "")) === titleKey(title))) throw new Error("An idea with this title already exists.");
  const idea = validateIdea({
    id: existing?.id ?? newIdeaId(), title, body: body.body, contact_ids: body.contact_ids, labels: body.labels,
    aliases: existing ? renamedAliases(existing as unknown as Idea, title) : [], created_on: existing?.created_on ?? todayInBaku(),
  });
  const known = new Set((await readAll("contacts")).map((contact) => contact.id));
  if (idea.contact_ids.some((contactId) => !known.has(contactId))) throw new Error("A person attached to this idea no longer exists. Refresh and try again.");
  return put("ideas", { ...idea, ...(existing ? { revision: body.revision ?? existing.revision } : {}) } as Item, !existing);
}
async function mergeContacts(body: Json): Promise<Item> {
  online();
  const permissions = await currentPermissions();
  const allowed = (permission: string) => permissions.includes("*") || permissions.includes(permission);
  if (!allowed("followups.view") || !allowed("followups.manage")) throw new Error("Merging contacts also requires permission to preserve their meeting-list schedules.");
  const ids = body.source_ids;
  const targetId = body.target_id;
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > 20 || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length || !ids.includes(targetId) || body.contact?.id !== targetId || typeof body.contact.name !== "string" || !body.contact.name.trim()) throw new Error("Choose distinct contacts and a valid surviving contact.");
  ids.forEach(cleanId);
  const sources = new Set(ids.filter((id) => id !== targetId));
  const { db, auth } = requireFirebase();
  const [meetings, actions, settings, canvases, messages, photos, listMembers] = await Promise.all(["meetings", "followup_actions", "followup_settings", "canvases", "holiday_messages", "photo_chunks", "meeting_list_members"].map(name => readAll(name)));
  const related: Array<{ name: string; item: Item }> = [];
  for (const item of meetings) if ((item.contact_ids ?? [item.contact_id]).some((id: string) => sources.has(id))) related.push({ name: "meetings", item });
  for (const item of actions) if (sources.has(item.contact_id)) related.push({ name: "followup_actions", item });
  for (const item of settings) if (sources.has(item.id)) related.push({ name: "followup_settings", item });
  for (const item of canvases) if (item.nodes?.some((node: Json) => node.contact_ids?.some((id: string) => sources.has(id)))) related.push({ name: "canvases", item });
  for (const item of messages) if (sources.has(item.contact_id)) related.push({ name: "holiday_messages", item });
  for (const item of photos) if (sources.has(item.contact_id) || item.contact_id === targetId) related.push({ name: "photo_chunks", item });
  for (const item of listMembers) if (sources.has(item.contact_id)) related.push({ name: "meeting_list_members", item });
  // Ideas follow the surviving contact when this member may change them; otherwise they keep the old ID until the sync stops on it.
  if (allowed("ideas.view") && allowed("ideas.manage")) for (const item of await readAll("ideas")) if (item.contact_ids?.some((id: string) => sources.has(id))) related.push({ name: "ideas", item });
  const membershipPlans = await Promise.all([...new Set(listMembers.filter((item) => sources.has(item.contact_id)).map((item) => String(item.list_id)))].map(async (listId) => ({
    listId,
    sources: listMembers.filter((item) => sources.has(item.contact_id) && item.list_id === listId).sort((a, b) => a.id.localeCompare(b.id)),
    target: listMembers.find((item) => item.contact_id === targetId && item.list_id === listId),
    id: await meetingListMemberId(listId, targetId),
  })));
  for (const item of await birthdayStates([...sources])) related.push({ name: "calendar_occurrence_states", item });
  // Connections move to the surviving contact (same rules as contact_links.remap_contact_links).
  const links = await linksOf(ids);
  const sourceLinks = links.filter((item) => sources.has(item.contact_a) || sources.has(item.contact_b));
  const targetLinks = new Map(links.filter((item) => !sourceLinks.includes(item)).map((item) => [item.id, item]));
  const plannedLinks = new Map<string, { contact_a: string; contact_b: string; note: string; base?: Item }>();
  for (const item of sourceLinks) {
    related.push({ name: "contact_links", item });
    const a = sources.has(item.contact_a) ? targetId : item.contact_a;
    const b = sources.has(item.contact_b) ? targetId : item.contact_b;
    if (a === b) continue;
    const [contact_a, contact_b] = linkPair(a, b);
    const id = await linkId(contact_a, contact_b);
    const base = targetLinks.get(id);
    const prior = plannedLinks.get(id) ?? (base ? { contact_a, contact_b, note: String(base.note ?? ""), base } : undefined);
    plannedLinks.set(id, { contact_a, contact_b, note: prior ? joinNotes(prior.note, String(item.note ?? "")) : String(item.note ?? ""), base: prior?.base });
  }
  const linkWrites = [...plannedLinks.entries()].map(([id, plan]) => ({ id, ...plan, ref: doc(db, "contact_links", id) }));
  if (related.length + linkWrites.length + membershipPlans.length + ids.length > 220) throw new Error("This merge has too many linked records for one atomic operation. Review it in the local app.");
  const contactRefs = ids.map((id: string) => doc(db, "contacts", id));
  const relatedRefs = related.map(({ name, item }) => doc(db, name, item.id));
  const membershipTargetRefs = membershipPlans.map((item) => doc(db, "meeting_list_members", item.id));
  const targetSettingsRef = doc(db, "followup_settings", targetId);
  const saved = await runTransaction(db, async (tx) => {
    const [contactSnaps, relatedSnaps, targetSettings, membershipTargetSnaps] = await Promise.all([
      Promise.all(contactRefs.map((ref) => tx.get(ref))),
      Promise.all(relatedRefs.map((ref) => tx.get(ref))),
      tx.get(targetSettingsRef),
      Promise.all(membershipTargetRefs.map((ref) => tx.get(ref))),
    ]);
    const linkSnaps = await Promise.all(linkWrites.map((item) => tx.get(item.ref)));
    if (contactSnaps.some((snapshot) => !snapshot.exists())) throw new Error("A selected contact changed or was deleted. Refresh first.");
    const current = new Map(contactSnaps.map((snapshot) => [snapshot.id, snapshot.data()!]));
    for (const expected of body.expected_contacts ?? []) if (Number(expected?.revision ?? 0) !== Number(current.get(expected?.id)?.revision ?? -1)) throw new Error("A duplicate changed on another device. Refresh first.");
    const oldTarget = current.get(targetId)!;
    if (Number(body.contact.revision ?? 0) !== Number(oldTarget.revision ?? 0)) throw new Error("The surviving contact changed on another device. Refresh first.");
    if (relatedSnaps.some((snapshot) => !snapshot.exists())) throw new Error("Linked data changed on another device. Refresh first.");
    if (membershipPlans.some((plan, index) => membershipTargetSnaps[index].exists() !== Boolean(plan.target)
      || (plan.target && Number(membershipTargetSnaps[index].data()?.revision ?? 0) !== Number(plan.target.revision ?? 0)))) throw new Error("Meeting-list schedules changed on another device. Refresh first.");
    if (linkWrites.some((item, index) => linkSnaps[index].exists() !== Boolean(item.base) || (item.base && Number(linkSnaps[index].data()?.revision ?? 0) !== Number(item.base.revision ?? 0)))) throw new Error("Connections changed on another device. Refresh first.");
    const updatedAt = new Date().toISOString();
    const updatedBy = auth.currentUser?.uid ?? "";
    const { photo_url: _photoUrl, ...persisted } = body.contact;
    const final = { ...persisted, revision: Number(oldTarget.revision) + 1, updated_at: updatedAt, updated_by: updatedBy };
    tx.set(contactRefs[ids.indexOf(targetId)], final);
    for (let index = 0; index < ids.length; index++) if (ids[index] !== targetId) tx.delete(contactRefs[index]);
    const photoOwner = final.photo_file ? ids.find((id: string) => current.get(id)?.photo_file === final.photo_file) : undefined;
    const existingPhoto = related.filter((row) => row.name === "photo_chunks");
    for (let index = 0; index < related.length; index++) {
      const { name } = related[index];
      const ref = relatedRefs[index];
      const value = relatedSnaps[index].data()!;
      const meta = { revision: Number(value.revision ?? 0) + 1, updated_at: updatedAt, updated_by: updatedBy };
      if (name === "meetings") {
        const contactIds = [...new Set((value.contact_ids ?? [value.contact_id]).map((id: string) => sources.has(id) ? targetId : id))];
        tx.set(ref, { ...value, ...meta, contact_id: contactIds[0], contact_ids: contactIds });
      } else if (name === "followup_actions" || name === "holiday_messages") {
        tx.set(ref, { ...value, ...meta, contact_id: targetId, ...(name === "holiday_messages" ? { contact_name: final.name } : {}) });
      } else if (name === "canvases") {
        tx.set(ref, { ...value, ...meta, nodes: value.nodes.map((node: Json) => ({ ...node, contact_ids: [...new Set((node.contact_ids ?? []).map((id: string) => sources.has(id) ? targetId : id))] })) });
      } else if (name === "ideas") {
        tx.set(ref, { ...value, ...meta, contact_ids: [...new Set((value.contact_ids ?? []).map((id: string) => sources.has(id) ? targetId : id))].sort() });
      } else if (name === "followup_settings") {
        tx.delete(ref);
        if (!targetSettings.exists()) tx.set(targetSettingsRef, { ...value, id: targetId, revision: 1, updated_at: updatedAt, updated_by: updatedBy });
      } else if (name === "meeting_list_members") {
        tx.delete(ref);
      } else if (name === "calendar_occurrence_states" || name === "contact_links") {
        tx.delete(ref);
      }
    }
    for (const item of linkWrites) {
      const revision = item.base ? Number(item.base.revision ?? 0) + 1 : 1;
      tx.set(item.ref, { id: item.id, contact_a: item.contact_a, contact_b: item.contact_b, note: item.note, revision, updated_at: updatedAt, updated_by: updatedBy });
    }
    const membershipValues = new Map(related.map((row, index) => [row.item.id, relatedSnaps[index].data()!]));
    for (let index = 0; index < membershipPlans.length; index++) {
      const plan = membershipPlans[index];
      const values = plan.sources.map((item) => membershipValues.get(item.id)!).filter(Boolean);
      const latest = [plan.target?.last_contact_on, ...values.map((item) => item.last_contact_on)].filter((value): value is string => typeof value === "string").sort().at(-1) ?? null;
      if (plan.target) {
        if (latest !== (plan.target.last_contact_on ?? null)) tx.set(membershipTargetRefs[index], { ...plan.target, last_contact_on: latest,
          revision: Number(plan.target.revision ?? 0) + 1, updated_at: updatedAt, updated_by: updatedBy });
      } else {
        const base = values[0];
        tx.set(membershipTargetRefs[index], { ...base, id: plan.id, contact_id: targetId, last_contact_on: latest,
          revision: 1, updated_at: updatedAt, updated_by: updatedBy });
      }
    }
    if (photoOwner !== targetId) {
      const chosen = existingPhoto.filter((row) => row.item.contact_id === photoOwner);
      if (photoOwner && !chosen.length) throw new Error("Chosen photo is unavailable. Refresh first.");
      const chosenByIndex = new Map(chosen.map((row) => [row.item.index, row.item]));
      const targetChunks = existingPhoto.filter((row) => row.item.contact_id === targetId);
      const targetIndexes = new Set(targetChunks.map((row) => row.item.index));
      for (const row of targetChunks) {
        const replacement = chosenByIndex.get(row.item.index);
        const ref = doc(db, "photo_chunks", row.item.id);
        if (replacement) tx.set(ref, { ...replacement, id: row.item.id, contact_id: targetId });
        else tx.delete(ref);
      }
      for (const row of chosen) if (!targetIndexes.has(row.item.index)) {
        const id = `${targetId}_${row.item.index}`;
        tx.set(doc(db, "photo_chunks", id), { ...row.item, id, contact_id: targetId });
      }
    }
    for (const row of existingPhoto) if (row.item.contact_id !== targetId) tx.delete(doc(db, "photo_chunks", row.item.id));
    return _photoUrl ? { ...final, photo_url: _photoUrl } : final;
  });
  refreshContacts();
  return saved;
}
async function deleteContact(id: string, expectedRevision?: number) {
  online();
  id = cleanId(id);
  const { db, auth } = requireFirebase();
  const [meetings, actions, settings, canvases, photos, listMembers] = await Promise.all(["meetings", "followup_actions", "followup_settings", "canvases", "photo_chunks", "meeting_list_members"].map(name => readAll(name)));
  const related: Array<{ name: string; item: Item }> = [];
  for (const item of meetings) if ((item.contact_ids ?? [item.contact_id]).includes(id)) related.push({ name: "meetings", item });
  for (const item of actions) if (item.contact_id === id) related.push({ name: "followup_actions", item });
  for (const item of settings) if (item.id === id) related.push({ name: "followup_settings", item });
  for (const item of canvases) if (item.nodes?.some((node: Json) => node.contact_ids?.includes(id))) related.push({ name: "canvases", item });
  for (const item of photos) if (item.contact_id === id) related.push({ name: "photo_chunks", item });
  for (const item of listMembers) if (item.contact_id === id) related.push({ name: "meeting_list_members", item });
  for (const item of await birthdayStates([id])) related.push({ name: "calendar_occurrence_states", item });
  for (const item of await linksOf([id])) related.push({ name: "contact_links", item });
  if (holdsAll(await currentPermissions(), "ideas.view", "ideas.manage")) for (const item of await readAll("ideas")) if (item.contact_ids?.includes(id)) related.push({ name: "ideas", item });
  if (related.length > 180) throw new Error("This contact has too many linked records to delete atomically. Review it in the local app.");
  const ref = doc(db, "contacts", id);
  const linkedRefs = related.map((row) => doc(db, row.name, row.item.id));
  const deleted = await runTransaction(db, async (tx) => {
    const [contact, linked] = await Promise.all([tx.get(ref), Promise.all(linkedRefs.map((item) => tx.get(item)))]);
    if (!contact.exists()) return false;
    if (expectedRevision !== undefined && Number(contact.data().revision ?? 0) !== expectedRevision) throw new Error("This contact changed on another device. Refresh first.");
    if (linked.some((item) => !item.exists())) throw new Error("Linked data changed on another device. Refresh first.");
    const now = new Date().toISOString();
    const updatedBy = auth.currentUser?.uid ?? "";
    for (let index = 0; index < related.length; index++) {
      const { name } = related[index];
      const value = linked[index].data()!;
      const linkedRef = linkedRefs[index];
      if (name === "meetings") {
        const ids = (value.contact_ids ?? [value.contact_id]).filter((participant: string) => participant !== id);
        if (!ids.length) tx.delete(linkedRef);
        else tx.set(linkedRef, { ...value, contact_id: ids[0], contact_ids: ids, revision: Number(value.revision ?? 0) + 1, updated_at: now, updated_by: updatedBy });
      } else if (name === "canvases") {
        tx.set(linkedRef, { ...value, nodes: value.nodes.map((node: Json) => ({ ...node, contact_ids: (node.contact_ids ?? []).filter((contactId: string) => contactId !== id) })), revision: Number(value.revision ?? 0) + 1, updated_at: now, updated_by: updatedBy });
      } else if (name === "ideas") {
        tx.set(linkedRef, { ...value, contact_ids: (value.contact_ids ?? []).filter((contactId: string) => contactId !== id), revision: Number(value.revision ?? 0) + 1, updated_at: now, updated_by: updatedBy });
      } else tx.delete(linkedRef);
    }
    tx.delete(ref);
    return true;
  });
  if (deleted) window.dispatchEvent(new CustomEvent("contactgraph:contact-deleted", { detail: { id } }));
  refreshContacts();
  return deleted;
}

async function route(url: URL, options?: RequestInit): Promise<Response> {
  const path = decodeURIComponent(url.pathname);
  const method = options?.method?.toUpperCase() ?? "GET";
  try {
    if (path === "/api/auth/logout" && method === "POST") { await secureSignOut(parse(options).discard_pending === true); resetFirebaseApi(); return response({ ok: true }); }
    if (path === "/api/auth/config") return response({ mode: "google" });
    if (path === "/api/auth/admin" && method === "GET") {
      const [members, roles] = await Promise.all([readAll("members"), readAll("roles")]);
      return response({
        users: members.map((member) => ({ ...member, email: member.email || member.id, must_change_password: false, passkey_count: 0 })),
        roles, permission_modules: permissionModules,
        available_permissions: permissionModules.flatMap((module) => module.permissions.map((permission) => permission.key)),
      });
    }
    if (path === "/api/auth/users" && method === "PUT") {
      online();
      const body = parse(options);
      const email = String(body.email ?? "").trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) throw new Error("Enter a valid Google email.");
      if (body.role_id === "owner" || typeof body.role_id !== "string" || !await readOne("roles", body.role_id)) throw new Error("Choose a valid non-owner role.");
      if (typeof body.display_name !== "string" || !body.display_name.trim() || typeof body.username !== "string" || !body.username.trim()) throw new Error("Enter a username and display name.");
      const { db } = requireFirebase();
      const prior = await readOne("members", email);
      if (prior?.role_id === "owner") throw new Error("Owner account cannot be edited here.");
      const account = { id: email, email, username: body.username.trim(), display_name: body.display_name.trim(), role_id: body.role_id, active: body.active !== false };
      if (body.id && body.id !== email) {
        const old = await readOne("members", cleanId(String(body.id)));
        if (!old || old.role_id === "owner" || prior) throw new Error("Email change conflicts with an existing account.");
        const batch = writeBatch(db);
        batch.set(doc(db, "members", email), account);
        batch.delete(doc(db, "members", old.id));
        await batch.commit();
      } else await setDoc(doc(db, "members", email), account);
      return response({ ok: true });
    }
    if (path === "/api/auth/roles" && method === "PUT") {
      online();
      const body = parse(options);
      const id = cleanId(String(body.id || crypto.randomUUID()));
      const allowedKeys = new Set(permissionModules.flatMap((module) => module.permissions.map((permission) => permission.key)));
      if (id === "owner" || typeof body.name !== "string" || !body.name.trim() || !Array.isArray(body.permissions) || !body.permissions.includes("contacts.view") || body.permissions.some((permission: unknown) => typeof permission !== "string" || !allowedKeys.has(permission))) throw new Error("Invalid role or permissions.");
      const { db } = requireFirebase();
      await setDoc(doc(db, "roles", id), { id, name: body.name.trim(), permissions: [...new Set(body.permissions)] });
      return response({ ok: true });
    }
    if (path === "/api/contacts/overrides" && method === "GET") {
      const [contacts, chunks] = await Promise.all([readRows("contacts"), readAll("photo_chunks")]);
      const byContact = new Map<string, Item[]>();
      for (const chunk of chunks) {
        if (!byContact.has(chunk.contact_id)) byContact.set(chunk.contact_id, []);
        byContact.get(chunk.contact_id)!.push(chunk);
      }
      for (const contact of contacts) {
        const parts = byContact.get(contact.id);
        if (parts?.length && parts.length === parts[0].total) {
          try {
            const base64 = parts.sort((a, b) => a.index - b.index).map((part) => part.data).join("");
            const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
            const digest = await crypto.subtle.digest("SHA-256", bytes);
            const sha256 = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
            if (sha256 === parts[0].sha256) contact.photo_url = `data:${parts[0].mime};base64,${base64}`;
          } catch { /* An invalid photo must not hide the contact directory. */ }
        }
      }
      return response({ contacts });
    }
    const timeline = /^\/api\/contacts\/([^/]+)\/timeline$/.exec(path);
    if (timeline && method === "GET") {
      // Shared with the Mac/Hermes server: 403 without contacts.view, 400/404 for bad input, role-filtered entries (B-028).
      const permissions = await currentPermissions();
      const result = await timelineRoute({
        contactId: timeline[1], limit: url.searchParams.get("limit"), cursor: url.searchParams.get("cursor"),
        can: (permission: string) => permissions.includes("*") || permissions.includes(permission),
        contactExists: async (id: string) => { try { return Boolean(await readOne("contacts", cleanId(id))); } catch { return false; } },
        load: {
          meetings: () => readRows("meetings"), followups: () => followupsView(), messages: () => readRows("holiday_messages"),
          states: () => readAll("calendar_occurrence_states", "birthday"),
        },
      });
      return new Response(JSON.stringify(result.body), { status: result.status, headers: { "content-type": "application/json", ...(result.status === 200 ? { "cache-control": "private, no-store" } : {}) } });
    }
    if (path === "/api/contacts" && method === "POST") {
      const item = parse(options) as Item;
      if (typeof item.name !== "string" || !item.name.trim() || item.name.length > 300) throw new Error("Enter a valid contact name.");
      item.sort_order ??= Date.now();
      return response({ contact: await put("contacts", item, true) });
    }
    const contact = /^\/api\/contacts\/([^/]+)$/.exec(path);
    if (contact) {
      const id = cleanId(contact[1]);
      if (method === "DELETE") { await deleteContact(id, knownRevisions.get(cacheKey("contacts", id))); return response({ deleted: true }); }
      if (method === "PUT") { const item = parse(options) as Item; if (item.id !== id || typeof item.name !== "string" || !item.name.trim() || item.name.length > 300) throw new Error("Invalid contact."); return response({ contact: await put("contacts", item, false) }); }
    }
    if (path === "/api/contacts/bulk" && method === "POST") {
      const body = parse(options);
      if (!Array.isArray(body.ids)) throw new Error("Choose contacts first.");
      if (body.action === "delete") { online(); let changed = 0; for (const id of [...new Set(body.ids)]) if (await deleteContact(id, knownRevisions.get(cacheKey("contacts", id)))) changed++; return response({ changed }); }
      if (body.action === "tags") {
        const add = body.add_tags ?? [];
        const remove = body.remove_tags ?? [];
        if (!Array.isArray(add) || !Array.isArray(remove) || [...add, ...remove].some((tag) => typeof tag !== "string" || !tag.trim() || tag.length > 200)) throw new Error("Invalid tags.");
        const changed = await batchContacts(body.ids, (item) => {
          const labels = [...new Set([...(Array.isArray(item.labels) ? item.labels : []), ...add.map((tag: string) => tag.trim())])].filter((tag) => !remove.includes(tag));
          return JSON.stringify(labels) === JSON.stringify(item.labels ?? []) ? item : { ...item, labels };
        });
        return response({ changed });
      }
      throw new Error("Invalid bulk action.");
    }
    if (path === "/api/contacts/merge-tags" && method === "POST") {
      const body = parse(options);
      if (!Array.isArray(body.tags) || body.tags.length === 0 || body.tags.some((tag) => typeof tag !== "string" || !tag.trim()) || typeof body.target_tag !== "string" || !body.target_tag.trim()) throw new Error("Choose tags and a target name.");
      const tags = new Set<string>(body.tags);
      const target = body.target_tag.trim();
      const matching = (await readAll("contacts")).filter((item) => item.labels?.some((tag: string) => tags.has(tag))).map((item) => item.id);
      const changed = await batchContacts(matching, (item) => ({ ...item, labels: [...new Set((item.labels ?? []).map((tag: string) => tags.has(tag) ? target : tag))] }));
      // Ideas carry the same tag names; rename them too when this member may change ideas.
      if (holdsAll(await currentPermissions(), "ideas.view", "ideas.manage")) for (const item of await readRows("ideas")) {
        if (!item.labels?.some((tag: string) => tags.has(tag))) continue;
        await put("ideas", validateIdea({ ...item, labels: item.labels.map((tag: string) => tags.has(tag) ? target : tag) }) as unknown as Item, false);
      }
      return response({ changed });
    }
    if ((path === "/api/contacts/merge-contacts" || path === "/api/duplicates/merge") && method === "POST") return response({ contact: await mergeContacts(parse(options)) });
    if (path === "/api/duplicates/delete" && method === "POST") {
      const body = parse(options);
      if (!Array.isArray(body.ids) || body.ids.length < 1 || body.ids.length > 2) throw new Error("Choose one or two duplicate contacts.");
      online();
      const expected = new Map<string, number>((body.expected_pair ?? []).map((item: Item) => [item.id, Number(item.revision ?? 0)]));
      let changed = 0;
      for (const id of body.ids) if (await deleteContact(id, expected.get(id) ?? knownRevisions.get(cacheKey("contacts", id)))) changed++;
      return response({ changed });
    }
    if (path === "/api/meetings" && method === "GET") {
      const contactId = url.searchParams.get("contact_id");
      return response({ meetings: (await readRows("meetings")).filter((item) => !contactId || item.contact_id === contactId || item.contact_ids?.includes(contactId)).sort((a, b) => String(b.date).localeCompare(String(a.date))) });
    }
    if (path === "/api/meetings" && method === "POST") { const item = parse(options) as Item; item.id ||= crypto.randomUUID(); if (!Array.isArray(item.contact_ids) || !item.contact_ids.length || typeof item.insights !== "string" || item.insights.length > 100000) throw new Error("Choose a contact and enter valid meeting notes."); return response({ meeting: await put("meetings", item, true) }); }
    if (path === "/api/meeting-recordings" && method === "GET") {
      const meetingId = url.searchParams.get("meeting_id");
      const remote = await readRows("meeting_recordings");
      const local = isTrustedDevice() ? (await listLocalRecordings(localRecordingUid())).map((row) => localRecordingItem(row.item as Item)) : [];
      const merged = new Map(remote.map((item) => [item.id, item]));
      for (const item of local) if (!merged.has(item.id)) merged.set(item.id, item);
      return response({ recordings: [...merged.values()].filter((item) => !meetingId || item.meeting_id === meetingId).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) });
    }
    const recordingUpload = /^\/api\/meetings\/([^/]+)\/recordings$/.exec(path);
    if (recordingUpload && method === "POST") {
      online();
      const meetingId = cleanId(recordingUpload[1]);
      if (!await readOne("meetings", meetingId)) throw new Error("Save the meeting before adding a recording.");
      const blob = options?.body;
      if (!(blob instanceof Blob) || blob.size < 1 || blob.size > 250_000_000) throw new Error("Recording must be between 1 byte and 250 MB.");
      const mime = blob.type.split(";", 1)[0].toLowerCase();
      const extension = recordingTypes.get(mime);
      if (!extension || !await validRecordingMagic(blob, mime)) throw new Error("Use a valid WebM, MP4, or Ogg audio recording.");
      const duration = Number(new Headers(options?.headers).get("x-recording-duration-ms") || 0);
      if (!Number.isInteger(duration) || duration < 1 || duration > 14_400_000) throw new Error("Recording duration must be no more than four hours.");
      const id = crypto.randomUUID();
      const storage_name = `meeting-recordings/${meetingId}/${id}${extension}`;
      const timestamp = new Date().toISOString();
      const item: Item = { id, meeting_id: meetingId, duration_ms: duration, mime_type: mime, size_bytes: blob.size, sha256: await sha256(blob), storage_name, transcript: "", transcript_status: "pending", transcript_language: "", transcript_model: "", created_at: timestamp, updated_at: timestamp, revision: 0 };
      const saved = await put("meeting_recordings", item, true);
      try { await uploadBytes(ref(requireFirebaseStorage(), storage_name), blob, { contentType: mime, customMetadata: { recordingId: id, meetingId, sha256: item.sha256 } }); }
      catch (error) {
        await remove("meeting_recordings", id).catch(() => undefined);
        if (!isTrustedDevice()) throw new Error("Cloud audio storage is unavailable. Enable trusted-device offline access in Settings to keep this recording safely on this device.", { cause: error });
        await saveLocalRecording(localRecordingUid(), item, blob);
        return response({ recording: localRecordingItem(item), warning: "Cloud audio storage is unavailable. This recording is saved only on this trusted device and is waiting to sync." }, 202);
      }
      return response({ recording: saved }, 201);
    }
    if (path === "/api/ideas" && method === "GET") {
      const contactId = url.searchParams.get("contact_id");
      const label = url.searchParams.get("label");
      const ideas = (await readRows("ideas")).filter((item) => (!contactId || item.contact_ids?.includes(contactId)) && (!label || item.labels?.includes(label)));
      return response({ ideas: ideas.sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")) || a.id.localeCompare(b.id)) });
    }
    if (path === "/api/ideas" && method === "POST") return response({ idea: await saveIdea(parse(options), null) }, 201);
    const ideaRoute = /^\/api\/ideas\/([^/]+)$/.exec(path);
    if (ideaRoute) {
      const id = cleanId(ideaRoute[1]);
      if (method === "GET") { const idea = (await readRows("ideas")).find((item) => item.id === id); return idea ? response({ idea }) : response({ error: "Idea not found." }, 404); }
      if (method === "PUT") return response({ idea: await saveIdea(parse(options), id) });
      if (method === "DELETE") { await remove("ideas", id); return response({ id, deleted: true }); }
    }
    if (path === "/api/contact-links" && method === "GET") {
      const contactId = url.searchParams.get("contact_id");
      return response({ links: (await readRows("contact_links")).filter((item) => !contactId || item.contact_a === contactId || item.contact_b === contactId).sort((a, b) => a.id.localeCompare(b.id)) });
    }
    if (path === "/api/contact-links" && method === "POST") return response(await createLinks(parse(options)), 201);
    const link = /^\/api\/contact-links\/([^/]+)$/.exec(path);
    if (link && method === "DELETE") { await remove("contact_links", link[1]); return response({ id: link[1], deleted: true }); }
    if (link && method === "PUT") {
      const body = parse(options);
      if (body.id !== link[1]) throw new Error("Connection id does not match.");
      const existing = (await readRows("contact_links")).find((item) => item.id === link[1]);
      if (!existing) throw new Error("Connection not found. Refresh and try again.");
      return response({ link: await put("contact_links", { ...existing, note: linkNote(body.note), revision: body.revision ?? existing.revision }, false) });
    }
    const meeting = /^\/api\/meetings\/([^/]+)$/.exec(path);
    if (meeting) {
      if (method === "DELETE") {
        for (const recording of (await readRows("meeting_recordings")).filter((item) => item.meeting_id === meeting[1])) {
          await deleteObject(ref(requireFirebaseStorage(), recording.storage_name)).catch(() => undefined);
          await remove("meeting_recordings", recording.id);
        }
        if (isTrustedDevice()) await deleteLocalRecordingsForMeeting(localRecordingUid(), meeting[1]);
        await remove("meetings", meeting[1]); return response({ deleted: true });
      }
      if (method === "PUT") { const item = parse(options) as Item; if (item.id !== meeting[1]) throw new Error("Meeting ID mismatch."); return response({ meeting: await put("meetings", item, false) }); }
    }
    const recording = /^\/api\/meeting-recordings\/([^/]+)(?:\/(audio|transcribe|upload))?$/.exec(path);
    if (recording) {
      const id = cleanId(recording[1]);
      const local = isTrustedDevice() ? await getLocalRecording(localRecordingUid(), id) : undefined;
      const item = local ? localRecordingItem(local.item as Item) : await readOne("meeting_recordings", id);
      if (!item) return response({ error: "Recording not found." }, 404);
      const action = recording[2] || "";
      if (method === "GET" && action === "audio") {
        const blob = local?.blob ?? await getBlob(ref(requireFirebaseStorage(), item.storage_name), 250_000_000);
        if (blob.size !== item.size_bytes || await sha256(blob) !== item.sha256) throw new Error("Recording integrity verification failed.");
        return new Response(blob, { status: 200, headers: { "content-type": item.mime_type, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });
      }
      if (method === "POST" && action === "transcribe") return response({ error: "Transcription is pending until Hermes has synchronized this recording." }, 409);
      if (method === "POST" && action === "upload" && local) {
        const persisted = Object.fromEntries(Object.entries(local.item).filter(([key]) => key !== "storage_backend" && key !== "pending_sync")) as Item;
        const saved = await put("meeting_recordings", persisted, true);
        try { await uploadBytes(ref(requireFirebaseStorage(), String(persisted.storage_name)), local.blob, { contentType: String(persisted.mime_type), customMetadata: { recordingId: id, meetingId: String(persisted.meeting_id), sha256: String(persisted.sha256) } }); }
        catch (error) { await remove("meeting_recordings", id).catch(() => undefined); throw new Error("Cloud audio storage is still unavailable. The recording remains safe on this device.", { cause: error }); }
        await deleteLocalRecording(localRecordingUid(), id);
        return response({ recording: saved });
      }
      if (method === "PUT" && !action) {
        const body = parse(options);
        if (typeof body.transcript !== "string" || body.transcript.length > 500_000) throw new Error("Invalid transcript.");
        if (local) {
          const original = local.item as Item;
          const updated: Item = { ...original, transcript: body.transcript.trim(), transcript_status: body.transcript.trim() ? "ready" : "pending", updated_at: new Date().toISOString(), revision: Number(original.revision ?? 0) + 1 };
          await saveLocalRecording(localRecordingUid(), updated, local.blob);
          return response({ recording: localRecordingItem(updated) });
        }
        return response({ recording: await put("meeting_recordings", { ...item, transcript: body.transcript.trim(), transcript_status: body.transcript.trim() ? "ready" : "pending", revision: body.revision ?? item.revision }, false) });
      }
      if (method === "DELETE" && !action) {
        if (local) { await deleteLocalRecording(localRecordingUid(), item.id); return response({ id: item.id, deleted: true }); }
        await deleteObject(ref(requireFirebaseStorage(), item.storage_name)).catch(() => undefined);
        await remove("meeting_recordings", item.id);
        return response({ id: item.id, deleted: true });
      }
    }
    if (path === "/api/canvases" && method === "GET") return response({ canvases: (await readRows("canvases")).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))) });
    if (path === "/api/canvases" && method === "POST") { const body = parse(options); const item: Item = { id: crypto.randomUUID(), title: String(body.title ?? "").trim(), nodes: [], created_at: new Date().toISOString() }; if (!item.title) throw new Error("Enter a canvas title."); return response({ canvas: await put("canvases", item, true) }); }
    const canvas = /^\/api\/canvases\/([^/]+)$/.exec(path);
    if (canvas) {
      if (method === "DELETE") { await remove("canvases", canvas[1]); return response({ deleted: true }); }
      if (method === "PUT") { const item = parse(options) as Item; if (item.id !== canvas[1] || !Array.isArray(item.nodes) || item.nodes.length > 300) throw new Error("Invalid canvas."); validateKanban(item.kanban ?? {}, item.nodes.map((node: Json) => node.id)); return response({ canvas: await put("canvases", item, false) }); }
    }
    if (path === "/api/holidays" && method === "GET") return response({ holidays: await readRows("holidays") });
    const calendarRoute = /^\/api\/calendar-(states|drafts)\/(birthday|holiday)$/.exec(path);
    if (calendarRoute) {
      const [, resource, kind] = calendarRoute;
      if (resource === "states" && method === "GET") return response({ states: (await overlay("calendar_occurrence_states", await readAll("calendar_occurrence_states", kind))).filter(item => item.event_type === kind) });
      if (method !== "POST") return response({ error: "Unsupported method." }, 405);
      const body = parse(options);
      const source = await readOne(kind === "birthday" ? "contacts" : "holidays", cleanId(body.source_id));
      if (!source) throw new Error("Occasion source no longer exists.");
      if (resource === "states") {
        const fields = ["id", "source_id", "occurrence_date", "status", "revision"];
        if (Object.keys(body).length !== fields.length || fields.some(key => !(key in body)) || !/^[A-Za-z0-9_-]{1,150}$/.test(body.source_id) || !validDate(body.occurrence_date) || body.id !== occurrenceId(kind, body.source_id, body.occurrence_date) || !["open", "handled", "no_action"].includes(body.status) || !Number.isInteger(body.revision) || body.revision < 0) throw new Error("Invalid occasion outcome.");
        const md = body.occurrence_date.slice(5);
        if (kind === "birthday" ? String(source.birthday ?? "").slice(-5) !== md : body.occurrence_date !== source.start_date && !(source.recurrence?.some((rule: string) => rule.includes("FREQ=YEARLY")) && String(source.start_date).slice(5) === md)) throw new Error("Occurrence date does not match its source.");
        const saved = await put("calendar_occurrence_states", { ...body, id: body.id, event_type: kind, changed_at: new Date().toISOString(), changed_by: requireFirebase().auth.currentUser!.uid }, body.revision === 0);
        return response(saved);
      }
      if (Object.keys(body).some(key => !["source_id", "contact_id", "content", "language"].includes(key)) || typeof body.content !== "string" || !body.content.trim() || body.content.length > 10000 || !["Azerbaijani", "English", "Russian"].includes(body.language) || (kind === "birthday" && body.source_id !== body.contact_id)) throw new Error("Invalid draft.");
      const contact = await readOne("contacts", cleanId(body.contact_id));
      if (!contact) throw new Error("Contact no longer exists.");
      return response({ saved: await saveGeneratedMessage({ holiday_id: kind === "birthday" ? "contactgraph-birthday" : body.source_id, holiday_title: kind === "birthday" ? "Birthday" : source.title, contact_id: contact.id, contact_name: contact.name, content: body.content, language: body.language, model: "manual", status: "generated", sent_at: null }) });
    }
    if (path === "/api/holiday-messages" && method === "GET") {
      const contactId = url.searchParams.get("contact_id");
      return response({ messages: (await readRows("holiday_messages")).filter((item) => !contactId || item.contact_id === contactId).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) });
    }
    const message = /^\/api\/holiday-messages\/([^/]+)$/.exec(path);
    if (message) {
      if (method === "DELETE") { await remove("holiday_messages", message[1]); return response({ deleted: true }); }
      if (method === "PUT") { const prior = await readOne("holiday_messages", message[1]); if (!prior) throw new Error("Message no longer exists."); const body = parse(options); const keys = Object.keys(body ?? {}); if (!keys.length || keys.some((key) => !["content", "status"].includes(key)) || ("content" in body && (typeof body.content !== "string" || !body.content.trim() || body.content.length > 10000)) || ("status" in body && !["generated", "sent"].includes(body.status))) throw new Error("Invalid draft."); const updated = await put("holiday_messages", { ...prior, ...body, id: prior.id, ...(body.status ? { sent_at: body.status === "sent" ? new Date().toISOString() : null } : {}) }, false); return response(updated); }
    }
    if (path === "/api/ai-availability" && method === "GET") {
      try { return response(await hermesRequest("availability")); }
      catch { return response({ configured: false, model: "" }); }
    }
    if (path === "/api/settings" && method === "GET") return response(await hermesRequest("settings"));
    if (path === "/api/settings/openai" && method === "PUT") return response(await hermesRequest("key", { method, body: options?.body }));
    if (path === "/api/settings/openai" && method === "DELETE") return response(await hermesRequest("key", { method }));
    if (path === "/api/settings/openai-model" && method === "PUT") return response(await hermesRequest("model", { method, body: options?.body }));
    if (path === "/api/birthdays/generate-message" && method === "POST") {
      const generated = await hermesRequest("birthday", { method, body: options?.body }) as { message: Json };
      return response({ message: await saveGeneratedMessage(generated.message) });
    }
    if (path === "/api/holidays/generate-messages" && method === "POST") {
      const generated = await hermesRequest("holiday", { method, body: options?.body }) as { messages: Json[] };
      const messages = [];
      for (const message of generated.messages) messages.push(await saveGeneratedMessage(message));
      return response({ messages });
    }
    if (path === "/api/holidays/regenerate-message" && method === "POST") {
      const body = parse(options);
      const generated = await hermesRequest("holiday", { method, body: JSON.stringify({ holiday_id: body.holiday_id, language: body.language, guidance: body.guidance, include_notes: body.include_notes === true, contact_ids: [body.contact_id] }) }) as { messages: Json[] };
      return response({ message: await saveGeneratedMessage(generated.messages[0]) });
    }
    if (path === "/api/followups" && method === "GET") return response(await followupsView());
    if (path === "/api/followups" && method === "POST") {
      const body = parse(options);
      if (body.type === "create") { if (!body.contact_id || !body.title || !/^\d{4}-\d{2}-\d{2}$/.test(body.due_date)) throw new Error("Invalid reminder."); const id = crypto.randomUUID(); await put("followup_actions", { id, contact_id: body.contact_id, title: String(body.title).slice(0, 200), due_date: body.due_date }, true); return response({ id }); }
      if (["complete", "delete", "reschedule"].includes(body.type)) { const prior = await readOne("followup_actions", body.id); if (!prior) throw new Error("Reminder no longer exists."); if (body.type === "delete") await remove("followup_actions", body.id); else await put("followup_actions", { ...prior, ...(body.type === "complete" ? { status: "done", completed_at: new Date().toISOString(), completed_on: todayBaku() } : { due_date: body.due_date }) }, false); return response({ ok: true }); }
      if (body.type === "set-cadence") { if (!Number.isInteger(body.cadence_days) || body.cadence_days < 7 || body.cadence_days > 365) throw new Error("Choose a cadence from 7 to 365 days."); const prior = await readOne("followup_settings", body.contact_id); await put("followup_settings", { ...(prior ?? { id: body.contact_id }), cadence_days: body.cadence_days }, !prior); return response({ ok: true }); }
      if (["snooze-suggestion", "dismiss-suggestion", "complete-suggestion"].includes(body.type)) {
        const suggestion = (await followupsView()).suggestions.find((item) => item.contact_id === body.contact_id);
        if (!suggestion) throw new Error("This suggestion is no longer active. Refresh follow-ups.");
        if (body.type === "snooze-suggestion" && (!/^\d{4}-\d{2}-\d{2}$/.test(body.due_date) || body.due_date <= todayBaku())) throw new Error("Choose a future snooze date.");
        const prior = await readOne("followup_settings", body.contact_id);
        if (body.type === "complete-suggestion") {
          const id = crypto.randomUUID();
          await put("followup_actions", { id, contact_id: body.contact_id, title: "Reconnect", due_date: todayBaku(), status: "done", completed_at: new Date().toISOString() }, true);
          if (prior) await put("followup_settings", { ...prior, snoozed_until: null }, false);
        } else {
          const update = body.type === "snooze-suggestion" ? { snoozed_until: body.due_date } : { dismissed_activity_on: suggestion.last_activity, snoozed_until: null };
          await put("followup_settings", { ...(prior ?? { id: body.contact_id, cadence_days: 30 }), ...update }, !prior);
        }
        return response({ ok: true });
      }
      return response({ error: "This follow-up action is unavailable in the Pages app." }, 501);
    }
    if (path === "/api/meeting-lists" && method === "GET") return response(await meetingListsView());
    if (path === "/api/meeting-lists" && method === "POST") return response(await mutateMeetingList(parse(options)));
    if (path === "/api/health" && method === "GET") return response(await healthView());
    if (path === "/api/health" && method === "POST") return response(await mutateHealth(parse(options)));
    if (path === "/api/osint" || path.startsWith("/api/osint/")) return hermesOsintFetch(path, options);
    if (path.startsWith("/api/hermes-chat/")) return hermesChatFetch(path, options);
    return response({ error: "This feature is not yet available in the Firebase Pages app." }, 501);
  } catch (error) { return errorResponse(error); }
}

export function installFirebaseApi() {
  window.addEventListener("online", () => { void syncPending(); });
  window.fetch = ((input: RequestInfo | URL, options?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
    return url.origin === window.location.origin && url.pathname.startsWith("/api/") ? route(url, options) : originalFetch(input, options);
  }) as typeof window.fetch;
}
export function resetFirebaseApi() {
  for (const entry of live.values()) entry.stop();
  live.clear();
  knownRevisions.clear();
}
