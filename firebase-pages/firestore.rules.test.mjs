import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { test, after } from "node:test";

const rules = readFileSync(new URL("./firestore.rules", import.meta.url), "utf8");
const storageRules = readFileSync(new URL("./storage.rules", import.meta.url), "utf8");
const env = await initializeTestEnvironment({ projectId: "demo-contactgraph", firestore: { rules }, storage: { rules: storageRules } });
after(async () => { await env.cleanup(); });
await env.withSecurityRulesDisabled(async (context) => {
  const db = context.firestore();
  await db.doc("members/owner@example.com").set({ id: "owner@example.com", email: "owner@example.com", role_id: "owner", active: true });
  await db.doc("members/assistant@example.com").set({ id: "assistant@example.com", email: "assistant@example.com", role_id: "assistant", active: true });
  await db.doc("members/tagger@example.com").set({ id: "tagger@example.com", email: "tagger@example.com", role_id: "tagger", active: true });
  await db.doc("roles/assistant").set({ id: "assistant", name: "Assistant", permissions: ["contacts.view", "contacts.create", "contacts.edit", "meetings.view"] });
  await db.doc("roles/tagger").set({ id: "tagger", name: "Tag editor", permissions: ["contacts.view", "tags.edit"] });
  await db.doc("members/followup-viewer@example.com").set({ id: "followup-viewer@example.com", email: "followup-viewer@example.com", role_id: "followup-viewer", active: true });
  await db.doc("roles/followup-viewer").set({ id: "followup-viewer", name: "Follow-up viewer", permissions: ["contacts.view", "followups.view"] });
  await db.doc("members/health-viewer@example.com").set({ id: "health-viewer@example.com", email: "health-viewer@example.com", role_id: "health-viewer", active: true });
  await db.doc("roles/health-viewer").set({ id: "health-viewer", name: "Health viewer", permissions: ["health.view"] });
  for (const role of ["merger", "merger-deleter"]) {
    await db.doc(`members/${role}@example.com`).set({ email: `${role}@example.com`, role_id: role, active: true });
    await db.doc(`roles/${role}`).set({ id: role, permissions: ["contacts.view", "contacts.merge", ...(role === "merger-deleter" ? ["contacts.delete"] : [])] });
  }
  await db.doc("contacts/person-1").set({ id: "person-1", name: "Person One", revision: 1, updated_at: "2026-10-27T00:00:00Z", updated_by: "migration", labels: [] });
  await db.doc("contacts/person-2").set({ id: "person-2", name: "Person Two", revision: 1, updated_at: "2026-10-27T00:00:00Z", updated_by: "migration", labels: [], private_note: "Keep this" });
});
const googleClaims = (email) => ({ email, email_verified: true, firebase: { sign_in_provider: "google.com" } });
const google = (email, uid) => env.authenticatedContext(uid, googleClaims(email)).firestore();
const googleStorage = (email, uid) => env.authenticatedContext(uid, googleClaims(email)).storage("demo-contactgraph.appspot.com");
const owner = google("owner@example.com", "owner-uid");
const assistant = google("assistant@example.com", "assistant-uid");
const tagger = google("tagger@example.com", "tagger-uid");
const contact = (id, revision, uid, name = "Person One") => ({ id, name, revision, updated_at: "2026-10-27T01:00:00Z", updated_by: uid, labels: [] });

test("unregistered, anonymous, and password identities cannot read private contacts", async () => {
  await assertFails(env.unauthenticatedContext().firestore().doc("contacts/person-1").get());
  await assertFails(google("stranger@example.com", "stranger-uid").doc("contacts/person-1").get());
  const password = env.authenticatedContext("password-uid", { email: "assistant@example.com", email_verified: true, firebase: { sign_in_provider: "password" } }).firestore();
  await assertFails(password.doc("contacts/person-1").get());
});

test("approved users can create a contact and unknown users cannot", async () => {
  const fresh = { id: "new-person", name: "New Person", emails: [], phones: [], labels: [], notes: "", birthday: "", sort_order: Date.now(), revision: 1, updated_at: "2026-11-02T00:00:00Z", updated_by: "assistant-uid" };
  await assertFails(env.unauthenticatedContext().firestore().doc("contacts/new-person").set(fresh));
  await assertFails(google("stranger@example.com", "stranger-uid").doc("contacts/new-person").set({ ...fresh, updated_by: "stranger-uid" }));
  await assertFails(assistant.doc("contacts/forged-id").set(fresh));
  await assertSucceeds(assistant.doc("contacts/new-person").set(fresh));
});

test("assistant can read and edit contacts but cannot delete or grant access", async () => {
  await assertSucceeds(assistant.doc("contacts/person-1").get());
  await assertSucceeds(assistant.doc("contacts/person-1").set(contact("person-1", 2, "assistant-uid", "Updated Person")));
  await assertFails(assistant.doc("contacts/person-1").delete());
  await assertFails(assistant.doc("members/new@example.com").set({ id: "new@example.com", email: "new@example.com", role_id: "assistant", active: true }));
  await assertFails(assistant.doc("roles/assistant").set({ id: "assistant", name: "Superuser", permissions: ["contacts.view", "users.manage"] }));
});

test("contact writes reject stale revisions, spoofed IDs, and local-only fields", async () => {
  await assertFails(assistant.doc("contacts/person-1").set(contact("person-1", 2, "assistant-uid", "Stale")));
  await assertFails(assistant.doc("contacts/person-1").set(contact("different-id", 3, "assistant-uid")));
  await assertFails(assistant.doc("contacts/person-1").set({ ...contact("person-1", 3, "assistant-uid"), photo_url: "data:image/png;base64,AA==" }));
});

test("tag editors can change labels but cannot add or remove unrelated fields", async () => {
  const labelsOnly = { ...contact("person-2", 2, "tagger-uid", "Person Two"), labels: ["Network"], private_note: "Keep this" };
  await assertSucceeds(tagger.doc("contacts/person-2").set(labelsOnly));
  await assertFails(tagger.doc("contacts/person-2").set({ ...labelsOnly, revision: 3, private_note: "unauthorized" }));
  await assertFails(tagger.doc("contacts/person-2").set({ id: "person-2", name: "Person Two", revision: 3, updated_at: labelsOnly.updated_at, updated_by: "tagger-uid" }));
});

test("owner may manage assistant access but cannot edit or remove owner account", async () => {
  await assertSucceeds(owner.doc("members/new@example.com").set({ id: "new@example.com", email: "new@example.com", role_id: "assistant", active: true }));
  await assertFails(owner.doc("members/owner@example.com").delete());
  await assertFails(owner.doc("members/owner@example.com").update({ active: false }));
  await assertSucceeds(owner.doc("roles/other").set({ id: "other", name: "Other", permissions: ["contacts.view"] }));
  await assertFails(owner.doc("roles/other").update({ permissions: ["contacts.view", "made.up"] }));
});

test("private photos and unknown collections stay closed", async () => {
  await assertFails(env.unauthenticatedContext().firestore().doc("photo_chunks/person-1_0").get());
  await assertFails(assistant.doc("photo_chunks/person-1_0").set({ id: "person-1_0", contact_id: "person-1", index: 0, total: 1, mime: "text/plain", data: "AA==" }));
  await assertSucceeds(assistant.doc("photo_chunks/person-1_0").set({ id: "person-1_0", contact_id: "person-1", index: 0, total: 1, mime: "image/jpeg", sha256: "0".repeat(64), data: "AA==" }));
  await assertFails(owner.doc("unexpected/private").get());
});

test("meeting recordings require a meeting, valid metadata, and meeting permissions", async () => {
  const meeting = { id: "meeting-1", contact_id: "person-1", contact_ids: ["person-1"], date: "2026-11-18", insights: "", revision: 1, updated_at: "2026-11-18T10:00:00Z", updated_by: "owner-uid" };
  await assertSucceeds(owner.doc("meetings/meeting-1").set(meeting));
  const recording = { id: "recording-1", meeting_id: "meeting-1", duration_ms: 1000, mime_type: "audio/webm", size_bytes: 4,
    sha256: "a".repeat(64), storage_name: "meeting-recordings/meeting-1/recording-1.webm", transcript: "", transcript_status: "pending",
    transcript_language: "", transcript_model: "", revision: 1, updated_at: "2026-11-18T10:00:00Z", updated_by: "owner-uid" };
  await assertFails(assistant.doc("meeting_recordings/recording-1").set({ ...recording, updated_by: "assistant-uid" }));
  await assertFails(owner.doc("meeting_recordings/missing").set({ ...recording, id: "missing", meeting_id: "missing", storage_name: "meeting-recordings/missing/missing.webm" }));
  await assertFails(owner.doc("meeting_recordings/recording-1").set({ ...recording, size_bytes: 250000001 }));
  await assertSucceeds(owner.doc("meeting_recordings/recording-1").set(recording));
  await assertSucceeds(assistant.doc("meeting_recordings/recording-1").get());

  const metadata = { contentType: "audio/webm", customMetadata: { meetingId: "meeting-1", recordingId: "recording-1", sha256: "a".repeat(64) } };
  const ownerFiles = googleStorage("owner@example.com", "owner-uid");
  const assistantFiles = googleStorage("assistant@example.com", "assistant-uid");
  const ownerFile = ownerFiles.ref("meeting-recordings/meeting-1/recording-1.webm");
  await assertFails(env.unauthenticatedContext().storage("demo-contactgraph.appspot.com").ref(ownerFile.fullPath).put(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), metadata));
  await assertFails(assistantFiles.ref(ownerFile.fullPath).put(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), metadata));
  await assertSucceeds(ownerFile.put(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]), metadata));
  await assertSucceeds(assistantFiles.ref(ownerFile.fullPath).getDownloadURL());
  await assertFails(ownerFiles.ref("meeting-recordings/meeting-1/bad.webm").put(new Uint8Array([1]), { contentType: "text/plain", customMetadata: { meetingId: "meeting-1", recordingId: "bad", sha256: "b".repeat(64) } }));
});

test("meeting lists enforce follow-up permissions, references, and schedule fields", async () => {
  await env.withSecurityRulesDisabled(async (context) => context.firestore().doc("contacts/meeting-list-person").set(contact("meeting-list-person", 1, "migration")));
  const viewer = google("followup-viewer@example.com", "followup-viewer-uid");
  const list = { id: "list-1", name: "Monthly network", cadence_days: 30, revision: 1, updated_at: "2026-11-22T10:00:00Z", updated_by: "owner-uid" };
  const member = { id: "mlm-" + "a".repeat(40), list_id: "list-1", contact_id: "meeting-list-person", cadence_days: null, snoozed_until: null, last_contact_on: null, joined_on: "2026-11-22", revision: 1, updated_at: "2026-11-22T10:00:00Z", updated_by: "owner-uid" };
  await assertFails(assistant.doc("meeting_lists/list-1").get());
  await assertSucceeds(owner.doc("meeting_lists/list-1").set(list));
  await assertSucceeds(viewer.doc("meeting_lists/list-1").get());
  await assertFails(viewer.doc("meeting_lists/list-2").set({ ...list, id: "list-2", updated_by: "followup-viewer-uid" }));
  await assertFails(owner.doc("meeting_list_members/bad-contact").set({ ...member, id: "bad-contact", contact_id: "missing" }));
  await assertFails(owner.doc("meeting_list_members/bad-date").set({ ...member, id: "bad-date", joined_on: "2026-02-30" }));
  await assertFails(owner.doc("meeting_list_members/bad-cadence").set({ ...member, id: "bad-cadence", cadence_days: 2 }));
  await assertFails(owner.doc("meeting_list_members/extra").set({ ...member, id: "extra", unexpected: true }));
  await assertSucceeds(owner.doc(`meeting_list_members/${member.id}`).set(member));
  await assertSucceeds(viewer.doc(`meeting_list_members/${member.id}`).get());
  await assertSucceeds(google("merger-deleter@example.com", "merger-deleter-uid").doc(`meeting_list_members/${member.id}`).get());
  await assertFails(viewer.doc(`meeting_list_members/${member.id}`).delete());
  await assertFails(owner.doc(`meeting_list_members/${member.id}`).set({ ...member, contact_id: "person-1", revision: 2 }));
  const cleanup = owner.batch();
  cleanup.delete(owner.doc("contacts/meeting-list-person"));
  cleanup.delete(owner.doc(`meeting_list_members/${member.id}`));
  await assertSucceeds(cleanup.commit());
  await assertSucceeds(owner.doc("meeting_lists/list-1").delete());
});

test("merge permission cannot delete contacts; an authorized merge is atomic", async () => {
  await owner.doc("contacts/merge-target").set(contact("merge-target", 1, "owner-uid"));
  await owner.doc("contacts/merge-source").set(contact("merge-source", 1, "owner-uid"));
  const mergeOnly = google("merger@example.com", "merger-uid");
  await assertFails(mergeOnly.doc("contacts/merge-source").delete());
  const denied = mergeOnly.batch();
  denied.set(mergeOnly.doc("contacts/merge-target"), contact("merge-target", 2, "merger-uid", "Merged"));
  denied.delete(mergeOnly.doc("contacts/merge-source"));
  await assertFails(denied.commit());
  if ((await owner.doc("contacts/merge-target").get()).data().revision !== 1) throw new Error("Denied merge partially applied");
  const merger = google("merger-deleter@example.com", "merger-deleter-uid");
  const allowed = merger.batch();
  allowed.set(merger.doc("contacts/merge-target"), contact("merge-target", 2, "merger-deleter-uid", "Merged"));
  allowed.delete(merger.doc("contacts/merge-source"));
  await assertSucceeds(allowed.commit());
});

test("photos require canonical ownership, a surviving contact, and a valid digest", async () => {
  const photo = (contactId, index = 0) => ({ id: `${contactId}_${index}`, contact_id: contactId, index, total: 2, mime: "image/jpeg", sha256: "a".repeat(64), data: "AA==" });
  await assertFails(assistant.doc("photo_chunks/missing_0").set(photo("missing")));
  await assertFails(assistant.doc("photo_chunks/wrong-id").set({ ...photo("person-1"), id: "wrong-id" }));
  await assertFails(assistant.doc("photo_chunks/person-1_0").set({ ...photo("person-1"), contact_id: "person-2" }));
  await assertFails(assistant.doc("photo_chunks/person-1_0").set({ ...photo("person-1"), index: 1 }));
  await assertFails(assistant.doc("photo_chunks/person-1_0").set({ ...photo("person-1"), sha256: "z".repeat(64) }));
  const create = assistant.batch();
  create.set(assistant.doc("contacts/photo-new"), contact("photo-new", 1, "assistant-uid"));
  create.set(assistant.doc("photo_chunks/photo-new_0"), photo("photo-new"));
  await assertSucceeds(create.commit());
  const orphan = owner.batch();
  orphan.delete(owner.doc("contacts/photo-new"));
  orphan.set(owner.doc("photo_chunks/photo-new_1"), photo("photo-new", 1));
  await assertFails(orphan.commit());
  // Cleanup must remain possible even after legacy data lost its contact.
  await env.withSecurityRulesDisabled(async (context) => context.firestore().doc("contacts/photo-new").delete());
  await assertSucceeds(assistant.doc("photo_chunks/photo-new_0").delete());
});

test("three-way sync requests are authorized, single-flight, and cannot forge results", async () => {
  const path = "sync_control/threeway";
  const request = { id: "threeway", status: "queued", request_id: "11111111-1111-4111-8111-111111111111", requested_at: "2026-11-04T10:00:00.000Z", requested_by: "owner-uid" };
  await assertFails(env.unauthenticatedContext().firestore().doc(path).get());
  await assertFails(assistant.doc(path).get());
  await assertFails(assistant.doc(path).set({ ...request, requested_by: "assistant-uid" }));
  // B-004: the sync card's "Last verified" comes from this document; a role with settings.manage but without sync.run must not read it.
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc("members/settings-only@example.com").set({ role_id: "settings-only", active: true });
    await db.doc("roles/settings-only").set({ permissions: ["settings.manage", "contacts.view"] });
  });
  await assertFails(google("settings-only@example.com", "settings-only-uid").doc(path).get());
  await assertFails(owner.doc(path).set({ ...request, requested_by: "assistant-uid" }));
  await assertFails(owner.doc(path).set({ ...request, result: { contacts: 999 } }));
  await assertSucceeds(owner.doc(path).set(request));
  await assertFails(owner.doc(path).update({ request_id: "22222222-2222-4222-8222-222222222222" }));
  await assertFails(owner.doc(path).update({ status: "succeeded", result: { contacts: 1 } }));
  await env.withSecurityRulesDisabled(async (context) => context.firestore().doc(path).update({ status: "succeeded" }));
  await assertSucceeds(owner.doc(path).update({ status: "queued", request_id: "22222222-2222-4222-8222-222222222222", requested_at: "2026-11-04T11:00:00.000Z", requested_by: "owner-uid" }));
  await env.withSecurityRulesDisabled(async (context) => context.firestore().doc(path).set({ id: "threeway", status: "idle", worker_seen_at: "2026-11-04T11:00:00.000Z" }));
  await assertSucceeds(owner.doc(path).update({ status: "queued", request_id: "33333333-3333-4333-8333-333333333333", requested_at: "2026-11-04T12:00:00.000Z", requested_by: "owner-uid" }));
});

test("canvas Kanban validates board-local columns and enforces existing permissions", async () => {
  const board = { id: "kanban-board", title: "Board", nodes: [], revision: 1, updated_at: "2026-11-06T00:00:00Z", updated_by: "owner-uid",
    kanban: { columns: { todo: "To do" }, column_order: ["todo"], assignments: {}, card_order: [] } };
  await assertFails(assistant.doc("canvases/kanban-board").set({ ...board, updated_by: "assistant-uid" }));
  await assertFails(env.unauthenticatedContext().firestore().doc("canvases/kanban-board").set(board));
  await assertSucceeds(owner.doc("canvases/kanban-board").set(board));
  const updated = { ...board, revision: 2 };
  await assertFails(owner.doc("canvases/kanban-board").set({ ...updated, kanban: { ...board.kanban, assignments: { card: "other-board-status" } } }));
  await assertFails(owner.doc("canvases/kanban-board").set({ ...updated, kanban: { ...board.kanban, column_order: ["todo", "todo"] } }));
  await assertFails(owner.doc("canvases/kanban-board").set({ ...updated, kanban: { ...board.kanban, columns: { todo: 42 } } }));
  await assertSucceeds(owner.doc("canvases/kanban-board").set({ ...updated, kanban: { ...board.kanban, columns: { todo: "Ready" } } }));
});

test('calendar outcomes enforce source permissions, identity, dates and revisions', async () => {
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    await db.doc('contacts/calendar-person').set({ id: 'calendar-person', birthday: '--02-29' });
    await db.doc('holidays/calendar-holiday').set({ id: 'calendar-holiday', start_date: '2026-11-12', recurrence: ['RRULE:FREQ=YEARLY'] });
    await db.doc('members/calendar-editor@example.com').set({ role_id: 'calendar-editor', active: true });
    await db.doc('roles/calendar-editor').set({ permissions: ['contacts.view', 'drafts.manage'] });
  });
  const editor = google('calendar-editor@example.com', 'calendar-editor-uid');
  const item = { id: 'birthday:calendar-person:2028-02-29', event_type: 'birthday', source_id: 'calendar-person', occurrence_date: '2028-02-29', status: 'handled', revision: 1, changed_at: '2026-11-12T00:00:00Z', changed_by: 'owner-uid', updated_by: 'owner-uid', updated_at: '2026-11-12T00:00:00Z' };
  const ref = owner.doc(`calendar_occurrence_states/${item.id}`);
  await assertFails(assistant.doc(`calendar_occurrence_states/${item.id}`).set({ ...item, changed_by: 'assistant-uid', updated_by: 'assistant-uid' }));
  await assertFails(ref.set({ ...item, status: 'sent' }));
  await assertFails(ref.set({ ...item, unknown: true }));
  const invalid = { ...item, id: 'birthday:calendar-person:2027-02-29', occurrence_date: '2027-02-29' };
  await assertFails(owner.doc(`calendar_occurrence_states/${invalid.id}`).set(invalid));
  await assertSucceeds(ref.set(item));
  await assertFails(ref.set({ ...item, status: 'open' }));
  await assertSucceeds(ref.set({ ...item, status: 'open', revision: 2 }));
  await assertFails(ref.delete());
  await assertSucceeds(editor.collection('calendar_occurrence_states').where('event_type', '==', 'birthday').get());
  await assertFails(editor.collection('calendar_occurrence_states').get());
  const holiday = { ...item, id: 'holiday:calendar-holiday:2027-11-12', event_type: 'holiday', source_id: 'calendar-holiday', occurrence_date: '2027-11-12' };
  await assertFails(editor.doc(`calendar_occurrence_states/${holiday.id}`).set({ ...holiday, updated_by: 'calendar-editor-uid', changed_by: 'calendar-editor-uid' }));
  await assertSucceeds(owner.doc(`calendar_occurrence_states/${holiday.id}`).set(holiday));
  await assertFails(editor.doc(`calendar_occurrence_states/${holiday.id}`).get());
  await assertFails(env.unauthenticatedContext().firestore().doc(`calendar_occurrence_states/${item.id}`).get());
  // Birthday outcomes go only together with their contact (2026-11-17).
  const editorBatch = editor.batch();
  editorBatch.delete(editor.doc('contacts/calendar-person'));
  editorBatch.delete(editor.doc(`calendar_occurrence_states/${item.id}`));
  await assertFails(editorBatch.commit());
  await assertFails(owner.doc(`calendar_occurrence_states/${holiday.id}`).delete());
  const ownerBatch = owner.batch();
  ownerBatch.delete(owner.doc('contacts/calendar-person'));
  ownerBatch.delete(ref);
  await assertSucceeds(ownerBatch.commit());
});

test("connections need their own permission, a canonical pair and both contacts", async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    for (const id of ["link-a", "link-b", "link-c"]) await db.doc(`contacts/${id}`).set({ id, name: id, revision: 1, updated_at: "2026-11-18T00:00:00Z", updated_by: "migration", labels: [] });
    await db.doc("members/link-viewer@example.com").set({ role_id: "link-viewer", active: true });
    await db.doc("roles/link-viewer").set({ permissions: ["contacts.view", "connections.view"] });
  });
  const viewer = google("link-viewer@example.com", "link-viewer-uid");
  const id = (n) => `cl-${String(n).repeat(40)}`;
  const link = (contact_a, contact_b, extra = {}) => ({ id: id(1), contact_a, contact_b, note: "", revision: 1, updated_at: "2026-11-18T00:00:00Z", updated_by: "owner-uid", ...extra });
  const ref = owner.doc(`contact_links/${id(1)}`);
  await assertFails(ref.set(link("link-b", "link-a")));
  await assertFails(ref.set(link("link-a", "link-a")));
  await assertFails(ref.set(link("link-a", "missing-person")));
  await assertFails(ref.set(link("link-a", "link-b", { note: "x".repeat(501) })));
  await assertFails(ref.set(link("link-a", "link-b", { extra: true })));
  await assertFails(owner.doc("contact_links/not-a-link").set({ ...link("link-a", "link-b"), id: "not-a-link" }));
  await assertFails(viewer.doc(`contact_links/${id(1)}`).set(link("link-a", "link-b", { updated_by: "link-viewer-uid" })));
  await assertFails(assistant.doc(`contact_links/${id(1)}`).set(link("link-a", "link-b", { updated_by: "assistant-uid" })));
  await assertSucceeds(ref.set(link("link-a", "link-b", { note: "Met at a conference" })));
  await assertSucceeds(viewer.doc(`contact_links/${id(1)}`).get());
  await assertFails(assistant.doc(`contact_links/${id(1)}`).get());
  await assertFails(ref.set(link("link-a", "link-c", { revision: 2 })));
  await assertSucceeds(ref.set(link("link-a", "link-b", { note: "Updated", revision: 2 })));
  await assertFails(viewer.doc(`contact_links/${id(1)}`).delete());
  // A contact and its connections can be deleted together by someone who may delete contacts.
  const second = owner.doc(`contact_links/${id(2)}`);
  await assertSucceeds(second.set({ ...link("link-b", "link-c"), id: id(2) }));
  const batch = owner.batch();
  batch.delete(owner.doc("contacts/link-c"));
  batch.delete(second);
  await assertSucceeds(batch.commit());
  await assertSucceeds(ref.delete());
});

test("ideas are private to ideas.view, validated, and keep their creation day", async () => {
  await env.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await db.doc("members/idea-viewer@example.com").set({ role_id: "idea-viewer", active: true });
    await db.doc("roles/idea-viewer").set({ permissions: ["contacts.view", "ideas.view"] });
    await db.doc("members/everything-else@example.com").set({ role_id: "everything-else", active: true });
    await db.doc("roles/everything-else").set({ permissions: ["contacts.view", "contacts.edit", "contacts.delete", "contacts.merge", "tags.edit", "tags.merge", "canvases.view", "canvases.manage", "connections.view", "connections.manage", "health.view", "health.manage"] });
  });
  const viewer = google("idea-viewer@example.com", "idea-viewer-uid");
  const other = google("everything-else@example.com", "everything-else-uid");
  const id = "idea-0123456789abcdef0123";
  const idea = (extra = {}) => ({ id, title: "Regional study tour", body: "Link to [[Another idea]].", contact_ids: ["person-1"], labels: ["Education"], aliases: [],
    created_on: "2026-12-21", revision: 1, updated_at: "2026-12-21T08:00:00Z", updated_by: "owner-uid", ...extra });
  const ref = owner.doc(`ideas/${id}`);
  await assertFails(other.doc(`ideas/${id}`).set(idea({ updated_by: "everything-else-uid" })));
  await assertFails(viewer.doc(`ideas/${id}`).set(idea({ updated_by: "idea-viewer-uid" })));
  await assertFails(owner.doc("ideas/not-an-idea").set(idea({ id: "not-an-idea" })));
  await assertFails(ref.set(idea({ extra: true })));
  await assertFails(ref.set(idea({ title: "" })));
  await assertFails(ref.set(idea({ title: "x".repeat(121) })));
  await assertFails(ref.set(idea({ title: "Link [[inside]] a title" })));
  await assertFails(ref.set(idea({ title: "Heading # reference" })));
  await assertFails(ref.set(idea({ body: "x".repeat(20001) })));
  await assertFails(ref.set(idea({ contact_ids: Array.from({ length: 51 }, (_, n) => `p${n}`) })));
  await assertFails(ref.set(idea({ labels: Array.from({ length: 21 }, (_, n) => `t${n}`) })));
  await assertFails(ref.set(idea({ aliases: "Old title" })));
  await assertFails(ref.set(idea({ created_on: "2026-02-30" })));
  await assertFails(ref.set(idea({ revision: 2 })));
  // Mixed-script text up to the limit is accepted (a size check that counted bytes would refuse it).
  await assertSucceeds(ref.set(idea({ title: "Fikir: Bakı ↔ Москва", body: "Ə".repeat(10000) + "Ж".repeat(10000) })));
  await assertSucceeds(viewer.doc(`ideas/${id}`).get());
  await assertSucceeds(viewer.collection("ideas").get());
  await assertFails(other.doc(`ideas/${id}`).get());
  await assertFails(assistant.doc(`ideas/${id}`).get());
  await assertFails(tagger.collection("ideas").get());
  await assertFails(ref.set(idea({ revision: 2, created_on: "2026-12-22" })));
  await assertFails(ref.set(idea({ revision: 3, title: "Renamed" })));
  await assertSucceeds(ref.set(idea({ revision: 2, title: "Renamed", aliases: ["Fikir: Bakı ↔ Москва"] })));
  await assertFails(viewer.doc(`ideas/${id}`).delete());
  await assertFails(other.doc(`ideas/${id}`).delete());
  await assertSucceeds(ref.delete());
});

test("health log is private, validated, and merges days without rewriting others", async () => {
  const healthViewer = google("health-viewer@example.com", "health-viewer-uid");
  const profile = { id: "self", name: "Me", kind: "self", contact_id: null, habits: [{ id: "sport", label: "Sport", group: "good", target: null, weight: null }],
    supplements: ["Omega-3"], medicines: [], symptoms: ["Cough"], created_on: "2026-12-07", revision: 1, updated_at: "2026-12-07T08:00:00Z", updated_by: "owner-uid" };
  const day = (score) => ({ score, supplements: [], habits: ["sport"], symptoms: [], note: "", sleep: { total: 400, deep: null, rem: null, score: null }, temps: [], doses: [] });
  const month = { id: "self_2026-12", profile_id: "self", month: "2026-12", d01: day(9), revision: 1, updated_at: "2026-12-07T08:00:00Z", updated_by: "owner-uid" };
  await assertFails(owner.doc("health_months/self_2026-12").set(month));
  await assertFails(assistant.doc("health_profiles/self").set({ ...profile, updated_by: "assistant-uid" }));
  await assertFails(owner.doc("health_profiles/self").set({ ...profile, kind: "family" }));
  await assertFails(owner.doc("health_profiles/self").set({ ...profile, diagnosis: "x" }));
  await assertSucceeds(owner.doc("health_profiles/self").set(profile));
  await assertFails(assistant.doc("health_profiles/self").get());
  await assertFails(tagger.doc("health_months/self_2026-12").get());
  await assertSucceeds(healthViewer.doc("health_profiles/self").get());
  await assertFails(healthViewer.doc("health_months/self_2026-12").set({ ...month, updated_by: "health-viewer-uid" }));
  await assertFails(owner.doc("health_months/self_2026-12").set({ ...month, diagnosis: "x" }));
  await assertFails(owner.doc("health_months/self_2026-12").set({ ...month, d32: day(9) }));
  await assertFails(owner.doc("health_months/other_2026-12").set({ ...month, id: "other_2026-12" }));
  await assertFails(owner.doc("health_months/self_2026-02").set({ ...month, id: "self_2026-02", month: "2026-02", d30: day(9) }));
  await assertSucceeds(owner.doc("health_months/self_2026-12").set(month));
  await assertSucceeds(healthViewer.doc("health_months/self_2026-12").get());
  await assertFails(owner.doc("health_months/self_2026-12").set({ ...month, d02: day(8), revision: 1 }));
  await assertSucceeds(owner.doc("health_months/self_2026-12").set({ ...month, d02: day(8), revision: 2 }));
  await assertFails(owner.doc("health_months/self_2026-12").set({ ...month, d02: day(8), profile_id: "other", revision: 3 }));
  await assertFails(owner.doc("health_months/self_2026-12").set({ ...month, d02: day(8), revision: 3, updated_by: "someone-else" }));
  await assertFails(owner.doc("health_profiles/self").delete());
  await assertSucceeds(owner.doc("health_months/self_2026-12").delete());
  // An offline outbox may write a whole month at once; it must stay within the rules' evaluation budget.
  const full = { id: "self_2026-10", profile_id: "self", month: "2026-10", revision: 1, updated_at: "2026-12-07T08:00:00Z", updated_by: "owner-uid" };
  for (let index = 1; index <= 31; index++) full[`d${String(index).padStart(2, "0")}`] = { ...day(9), temps: [{ time: "08:00", value: 37.9 }], doses: [{ time: "08:10", name: "Syrup" }], note: "Busy day" };
  await assertSucceeds(owner.doc("health_months/self_2026-10").set(full));
  await assertSucceeds(owner.doc("health_months/self_2026-10").set({ ...full, d15: day(6), revision: 2 }));
  const changed = { ...full, revision: 3 };
  for (let index = 1; index <= 31; index++) changed[`d${String(index).padStart(2, "0")}`] = day(5);
  await assertSucceeds(owner.doc("health_months/self_2026-10").set(changed));
});
