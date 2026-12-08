import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AGENT_COLLECTIONS, createAgentOperations } from "./contactgraph-agent-operations.mjs";

test("read inventory includes every synced collection", () => {
  const registry = JSON.parse(readFileSync(new URL("../firebase-pages/sync-collections.json", import.meta.url), "utf8"));
  for (const entry of registry.synced) assert.ok(Object.hasOwn(AGENT_COLLECTIONS, entry.name), entry.name);
});

function fakeFirestore() {
  const rows = new Map([["members/owner@example.test", { active: true, role_id: "owner" }]]);
  const snapshot = (id, value) => ({ id, exists: value !== undefined, data: () => value });
  const doc = (collection, id) => ({
    id, path: `${collection}/${id}`,
    async get() { return snapshot(id, rows.get(this.path)); },
    async create(value) { if (rows.has(this.path)) throw new Error("already exists"); rows.set(this.path, value); },
  });
  const db = {
    rows,
    collection(name) {
      return {
        doc: id => doc(name, id),
        orderBy() {
          let after = ""; let count = 30;
          const query = {
            limit(value) { count = value; return query; },
            startAfter(value) { after = value; return query; },
            async get() {
              return { docs: [...rows].filter(([key]) => key.startsWith(`${name}/`) && key.slice(name.length + 1) > after)
                .sort(([a], [b]) => a.localeCompare(b)).slice(0, count)
                .map(([key, value]) => snapshot(key.slice(name.length + 1), value)) };
            },
          };
          return query;
        },
      };
    },
    runTransaction(fn) {
      return fn({
        get: ref => ref.get(),
        set: (ref, value) => rows.set(ref.path, value),
        update: (ref, value) => rows.set(ref.path, { ...rows.get(ref.path), ...value }),
        delete: ref => rows.delete(ref.path),
      });
    },
  };
  return db;
}

const web = "web:cg_test1";
const cfg = { ownerEmail: "owner@example.test", allowedChats: ["web:cg_*", "telegram:123"], now: () => Date.parse("2026-12-08T08:00:00Z"), uuid: (() => { let id = 0; return () => `test-${++id}`; })() };

test("owner read inventory is paginated and rejects arbitrary collections and chats", async () => {
  const db = fakeFirestore();
  db.rows.set("contacts/a", { id: "a", name: "Ada", notes: "private" });
  db.rows.set("contacts/b", { id: "b", name: "Baku" });
  const api = createAgentOperations(db, cfg);
  const first = await api.execute({ action: "list", collection: "contacts", chat: web, limit: 1 });
  assert.deepEqual(first.records.map(row => row.id), ["a"]);
  assert.equal(first.next, "a");
  const second = await api.execute({ action: "list", collection: "contacts", chat: web, limit: 1, after: first.next });
  assert.deepEqual(second.records.map(row => row.id), ["b"]);
  assert.equal((await api.execute({ action: "get", collection: "contacts", chat: web, id: "a" })).record.notes, "private");
  await assert.rejects(api.execute({ action: "list", collection: "agent_operations", chat: web }), { status: 404 });
  await assert.rejects(api.execute({ action: "list", collection: "contacts", chat: "telegram:999" }), { status: 403 });
  db.rows.set("members/owner@example.test", { active: false, role_id: "owner" });
  await assert.rejects(api.execute({ action: "get", collection: "contacts", chat: web, id: "a" }), { status: 403 });
});

test("write needs preview, same-chat approval and unchanged revision; retries are idempotent", async () => {
  const db = fakeFirestore();
  db.rows.set("contacts/a", { id: "a", name: "Ada", notes: "keep this", revision: 2 });
  const api = createAgentOperations(db, cfg);
  await assert.rejects(api.execute({ action: "prepare", collection: "contacts", chat: web, kind: "update", id: "a", expected_revision: 1, value: { name: "Ada B" } }), { status: 409 });
  const prepared = await api.execute({ action: "prepare", collection: "contacts", chat: web, kind: "update", id: "a", expected_revision: 2, value: { name: "Ada B" } });
  assert.equal(prepared.preview.before.name, "Ada");
  assert.equal((await api.execute({ action: "inspect", chat: web, operation_id: prepared.operation_id })).preview.after.notes, "keep this");
  await assert.rejects(api.execute({ action: "inspect", chat: "telegram:123", operation_id: prepared.operation_id }), { status: 403 });
  await assert.rejects(api.execute({ action: "commit", chat: "telegram:123", operation_id: prepared.operation_id }), { status: 403 });
  assert.deepEqual(await api.execute({ action: "commit", chat: web, operation_id: prepared.operation_id }), { ok: true, id: "a", already_applied: false });
  assert.equal(db.rows.get("contacts/a").revision, 3);
  assert.equal(db.rows.get("contacts/a").notes, "keep this");
  assert.deepEqual(await api.execute({ action: "commit", chat: web, operation_id: prepared.operation_id }), { ok: true, id: "a", already_applied: true });
});

test("approval fails after another device changes the record", async () => {
  const db = fakeFirestore();
  db.rows.set("contacts/a", { id: "a", name: "Ada", revision: 1 });
  const api = createAgentOperations(db, cfg);
  const prepared = await api.execute({ action: "prepare", collection: "contacts", chat: web, kind: "update", id: "a", expected_revision: 1, value: { name: "New" } });
  db.rows.set("contacts/a", { id: "a", name: "Other device", revision: 2 });
  await assert.rejects(api.execute({ action: "commit", chat: web, operation_id: prepared.operation_id }), { status: 409 });
  assert.equal(db.rows.get("contacts/a").name, "Other device");
});

test("unsafe operations and malformed records fail closed", async () => {
  const db = fakeFirestore();
  const api = createAgentOperations(db, cfg);
  await assert.rejects(api.execute({ action: "prepare", collection: "health_months", chat: web, kind: "create", value: {} }), { status: 403 });
  await assert.rejects(api.execute({ action: "prepare", collection: "contacts", chat: web, kind: "delete", id: "a", expected_revision: 0 }), { status: 403 });
  await assert.rejects(api.execute({ action: "prepare", collection: "contacts", chat: web, kind: "create", value: { name: "", revision: 5 } }), { status: 400 });
  await assert.rejects(api.execute({ action: "prepare", collection: "contacts", chat: web, kind: "create", value: { name: "Ada", admin: true } }), { status: 400 });
  await assert.rejects(api.execute({ action: "prepare", collection: "contacts", chat: web, kind: "create", value: { name: "Ada", birthday: "2026-02-31" } }), { status: 400 });
  await assert.rejects(api.execute({ action: "prepare", collection: "followup_actions", chat: web, kind: "create", value: { contact_id: "missing", title: "Call", due_date: "2026-12-10" } }), { status: 409 });
});
