import assert from "node:assert/strict";
import test from "node:test";
import { encodeTimelineCursor, paginateTimeline, timelineEntries } from "./contact-timeline.mjs";

test("timeline includes only the requested contact and sorts newest first", () => {
  const items = timelineEntries({
    contactId: "contact-a",
    meetings: [{ id: "m1", contact_id: "contact-a", date: "2026-10-10", insights: "Discussed launch" }, { id: "m2", contact_id: "contact-b", date: "2026-11-10", insights: "Private" }],
    followups: { actions: [{ id: "f1", contact_id: "contact-a", due_date: "2026-11-01", title: "Reconnect", status: "open" }] },
    messages: [{ sequence: 2, contact_id: "contact-a", created_at: "2026-09-01T10:00:00Z", content: "Synthetic greeting", status: "generated" }],
  });
  assert.deepEqual(items.map(item => item.id), ["followup:f1", "meeting:m1", "message:2"]);
  assert.equal(items.some(item => item.summary === "Private"), false);
});

test("timeline pagination is bounded and cursor-based", () => {
  const entries = timelineEntries({ contactId: "contact-a", meetings: [
    { id: "m3", contact_id: "contact-a", date: "2026-11-03", insights: "Three" },
    { id: "m2", contact_id: "contact-a", date: "2026-11-02", insights: "Two" },
    { id: "m1", contact_id: "contact-a", date: "2026-11-01", insights: "One" },
  ] });
  const first = paginateTimeline(entries, 2, null);
  const second = paginateTimeline(entries, 2, first.next_cursor);
  assert.deepEqual(first.items.map(item => item.id), ["meeting:m3", "meeting:m2"]);
  assert.deepEqual(second.items.map(item => item.id), ["meeting:m1"]);
  assert.equal(second.next_cursor, null);
  assert.throws(() => paginateTimeline(entries, 2, "not-a-real-cursor"), /Invalid timeline cursor/);
});

// B-028: negative tests for the shared route logic used by the Mac/Hermes server and the Firebase build.
import { timelineLimit, timelineProxyResponse, timelineRoute } from "./contact-timeline.mjs";

const sample = {
  meetings: [{ id: "m1", contact_id: "contact-a", date: "2026-10-10", insights: "Discussed launch" }],
  followups: { actions: [{ id: "f1", contact_id: "contact-a", due_date: "2026-11-01", title: "Reconnect", status: "open" }] },
  messages: [{ sequence: 2, contact_id: "contact-a", created_at: "2026-09-01T10:00:00Z", content: "Synthetic greeting", status: "generated" }],
  states: [{ id: "birthday:contact-a:2026-08-01", event_type: "birthday", source_id: "contact-a", occurrence_date: "2026-08-01", status: "handled", changed_at: "2026-08-01T09:00:00Z" }],
};

function harness(permissions, { exists = true } = {}) {
  const calls = [];
  const loader = (name) => async () => { calls.push(name); return sample[name]; };
  return {
    calls,
    input: {
      can: (permission) => permissions.includes("*") || permissions.includes(permission),
      contactExists: async (id) => { calls.push(`exists:${id}`); return exists; },
      load: { meetings: loader("meetings"), followups: loader("followups"), messages: loader("messages"), states: loader("states") },
    },
  };
}

test("a role without contacts.view is refused with 403 before anything is read", async () => {
  const h = harness(["meetings.view", "followups.view", "drafts.view"]);
  const result = await timelineRoute({ contactId: "contact-a", ...h.input });
  assert.equal(result.status, 403);
  assert.equal(result.body.error, "You do not have permission for this action.");
  assert.deepEqual(h.calls, []);
});

test("entry types the role may not view are absent and their loaders never run", async () => {
  const viewer = harness(["contacts.view"]);
  const onlyOccasions = await timelineRoute({ contactId: "contact-a", ...viewer.input });
  assert.equal(onlyOccasions.status, 200);
  assert.deepEqual(onlyOccasions.body.items.map((item) => item.source), ["occasion"]);
  assert.deepEqual(viewer.calls, ["exists:contact-a", "states"]);

  const meetings = harness(["contacts.view", "meetings.view"]);
  const withMeetings = await timelineRoute({ contactId: "contact-a", ...meetings.input });
  assert.deepEqual(withMeetings.body.items.map((item) => item.source).sort(), ["meeting", "occasion"]);
  assert.ok(!meetings.calls.includes("followups") && !meetings.calls.includes("messages"));

  const owner = harness(["*"]);
  const everything = await timelineRoute({ contactId: "contact-a", ...owner.input });
  assert.deepEqual(everything.body.items.map((item) => item.source).sort(), ["followup", "meeting", "message", "occasion"]);
});

test("bad limits, unknown contacts and bad ids are refused without echoing the id", async () => {
  for (const limit of ["0", "101", "abc", "1e2", "-1"]) {
    const h = harness(["*"]);
    const result = await timelineRoute({ contactId: "contact-a", limit, ...h.input });
    assert.equal(result.status, 400, limit);
    assert.equal(result.body.error, "Timeline limit must be from 1 to 100.");
    assert.deepEqual(h.calls, [], limit);
  }
  assert.equal(timelineLimit(null), 30);
  assert.equal(timelineLimit("100"), 100);
  const missing = harness(["*"], { exists: false });
  const notFound = await timelineRoute({ contactId: "made-up-contact-id", ...missing.input });
  assert.equal(notFound.status, 404);
  assert.equal(notFound.body.error, "Contact not found.");
  assert.ok(!JSON.stringify(notFound.body).includes("made-up-contact-id"));
  assert.deepEqual(missing.calls, ["exists:made-up-contact-id"]);
  for (const contactId of ["", "a\u0000b", "x".repeat(201), 42, null]) {
    const h = harness(["*"]);
    const result = await timelineRoute({ contactId, ...h.input });
    assert.equal(result.status, 400);
    assert.equal(result.body.error, "Invalid contact id.");
    assert.deepEqual(h.calls, []);
  }
});

test("a tampered cursor is refused with 400, whether malformed or pointing at a foreign entry", async () => {
  const malformed = harness(["*"]);
  const bad = await timelineRoute({ contactId: "contact-a", cursor: "not-a-real-cursor", ...malformed.input });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "Invalid timeline cursor.");
  assert.deepEqual(malformed.calls, []);
  const foreign = encodeTimelineCursor({ occurred_at: "2026-11-10T12:00:00Z", id: "meeting:m2" });
  const unknown = await timelineRoute({ contactId: "contact-a", cursor: foreign, ...harness(["*"]).input });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error, "Invalid timeline cursor.");
  const oversized = "A".repeat(501);
  assert.equal((await timelineRoute({ contactId: "contact-a", cursor: oversized, ...harness(["*"]).input })).status, 400);
});

test("a refusal from the proxied copy keeps its status instead of becoming 500", () => {
  const refused = Object.assign(new Error("Hermes returned 403."), { status: 403 });
  assert.deepEqual(timelineProxyResponse(refused), { status: 403, body: { error: "You do not have permission for this action." } });
  assert.deepEqual(timelineProxyResponse(Object.assign(new Error("Contact not found."), { status: 404 })), { status: 404, body: { error: "Contact not found." } });
  assert.deepEqual(timelineProxyResponse(Object.assign(new Error("Invalid timeline cursor."), { status: 400 })), { status: 400, body: { error: "Invalid timeline cursor." } });
  assert.equal(timelineProxyResponse(Object.assign(new Error("Hermes returned 502."), { status: 502 })), null);
  assert.equal(timelineProxyResponse(new Error("no status")), null);
  assert.equal(timelineProxyResponse(undefined), null);
});
