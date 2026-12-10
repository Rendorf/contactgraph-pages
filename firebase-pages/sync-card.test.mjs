import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// B-004: "Last verified" on the Settings sync card. Synthetic control documents only.
const source = readFileSync(new URL("./sync-verification.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const { syncVerification, ageText, VERIFIED_MAX_AGE_HOURS } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const now = new Date("2026-12-11T06:00:00Z"); // 10:00 in Baku

test("never verified until a verified run exists; malformed or missing data never crashes", () => {
  for (const control of [null, undefined, {}, { status: "failed", finished_at: "2026-12-10T20:00:00Z" }, { status: "succeeded" }, { status: "succeeded", finished_at: "not a date" }, { last_verified_at: 42 }]) {
    const result = syncVerification(control, now);
    assert.equal(result.label, "Never verified");
    assert.equal(result.verifiedAt, null);
    assert.deepEqual(result.copies, []);
    assert.match(result.warning, /No sync run has verified/);
  }
});

test("a fresh verified run shows Baku time and the copies, with no warning when Hermes was included", () => {
  const result = syncVerification({ status: "succeeded", last_verified_at: "2026-12-10T20:30:00Z", last_verified_copies: "Mac, Firebase, Hermes", last_hermes_verified_at: "2026-12-10T20:30:00Z" }, now);
  assert.equal(result.label, "11 Dec 2026, 00:30 (Baku)");
  assert.deepEqual(result.copies, ["Mac", "Firebase", "Hermes"]);
  assert.equal(result.warning, "");
});

test("age warnings: older than 48 hours, Hermes left out, Hermes stale", () => {
  assert.equal(VERIFIED_MAX_AGE_HOURS, 48);
  const stale = syncVerification({ last_verified_at: "2026-11-30T06:00:00Z", last_verified_copies: "Mac, Firebase, Hermes" }, now);
  assert.equal(stale.warning, "Not verified for 11 days · Hermes not verified for 11 days");
  const noHermes = syncVerification({ last_verified_at: "2026-12-11T05:00:00Z", last_verified_copies: "Mac, Firebase" }, now);
  assert.equal(noHermes.warning, "Hermes never verified");
  const hermesOld = syncVerification({ last_verified_at: "2026-12-11T05:00:00Z", last_verified_copies: "Mac, Firebase", last_hermes_verified_at: "2026-11-30T06:00:00Z" }, now);
  assert.equal(hermesOld.warning, "Hermes not verified for 11 days");
  assert.equal(ageText("2026-12-11T03:30:00Z", now), "2 hours");
  assert.equal(ageText("2026-12-09T05:00:00Z", now), "2 days");
});

test("a succeeded last run without the new fields falls back to finished_at; a later failed run keeps the persisted verification", () => {
  const fallback = syncVerification({ status: "succeeded", finished_at: "2026-12-11T04:00:00Z", result: { hermes_included: true } }, now);
  assert.equal(fallback.verifiedAt, "2026-12-11T04:00:00Z");
  assert.deepEqual(fallback.copies, ["Mac", "Firebase", "Hermes"]);
  assert.equal(fallback.warning, "");
  const noHermes = syncVerification({ status: "succeeded", finished_at: "2026-12-11T04:00:00Z", result: { hermes_included: false } }, now);
  assert.deepEqual(noHermes.copies, ["Mac", "Firebase"]);
  const failedLater = syncVerification({ status: "failed", finished_at: "2026-12-11T05:00:00Z", error: "x", last_verified_at: "2026-12-10T20:30:00Z", last_verified_copies: "Mac, Firebase" }, now);
  assert.equal(failedLater.label, "11 Dec 2026, 00:30 (Baku)");
  assert.equal(failedLater.warning, "Hermes never verified");
});

test("the card renders the helper and reads only the control document the rules gate by sync.run", () => {
  const card = readFileSync(new URL("./settings-module.tsx", import.meta.url), "utf8");
  assert.match(card, /const verification = syncVerification\(control\);/);
  assert.match(card, /<span>Last verified<\/span><strong>\{verification\.label\}<\/strong>/);
  assert.match(card, /if \(!can\("sync\.run"\)\) return null;/);
  const rules = readFileSync(new URL("./firestore.rules", import.meta.url), "utf8");
  assert.match(rules, /match \/sync_control\/\{id\} \{\s*allow get: if allowed\('sync\.run'\) && id == 'threeway';/);
  const rulesTest = readFileSync(new URL("./firestore.rules.test.mjs", import.meta.url), "utf8");
  assert.ok(rulesTest.includes('google("settings-only@example.com", "settings-only-uid").doc(path).get()'), "negative rules test for a role without sync.run exists");
});
