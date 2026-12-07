import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// Synthetic data only: the health log's real entries never appear in public tests.
const source = readFileSync(new URL("../app/health-model.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const model = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const day = (extra = {}) => model.validateDay({ score: 9, ...extra });

test("days are validated into one canonical shape, matching the Python store", () => {
  assert.deepEqual(day({ supplements: [" Omega-3 "], temps: [{ time: "08:00", value: 37.94 }] }), {
    score: 9, supplements: ["Omega-3"], habits: [], symptoms: [], note: "", sleep: null, temps: [{ time: "08:00", value: 37.9 }], doses: [],
  });
  assert.equal(model.canonical({ b: 1, a: [2, { d: null, c: "x" }] }), '{"a":[2,{"c":"x","d":null}],"b":1}');
  assert.deepEqual(model.validateSleep({ total: 365, deep: null, rem: 80, score: 81 }), { total: 365, deep: null, rem: 80, score: 81 });
});

test("invalid days are rejected with a readable reason", () => {
  for (const [value, reason] of [
    [{ score: 11 }, /score from 1 to 10/], [{ score: 9, diagnosis: "x" }, /unsupported fields/], [{}, /empty/],
    [{ score: 9, habits: ["Not An Id"] }, /valid habits/], [{ score: 9, supplements: ["A", "A"] }, /repeated/],
    [{ score: 9, temps: [{ time: "25:00", value: 37 }] }, /HH:MM/], [{ score: 9, temps: [{ time: "08:00", value: 45 }] }, /34 to 43/],
    [{ score: 9, sleep: { total: 0 } }, /total sleep/], [{ score: 9, doses: [{ time: "08:00" }] }, /time and a medicine/],
  ]) assert.throws(() => model.validateDay(value), reason);
});

test("profiles keep their kind and id together and validate habit targets", () => {
  const base = { ...model.defaultProfile("self", "Me"), created_on: "2026-12-07" };
  assert.equal(model.validateProfile(base, "self").habits.find((habit) => habit.id === "sport").target.percent, 18);
  assert.throws(() => model.validateProfile({ ...base, kind: "family" }, "self"), /profile type/);
  assert.throws(() => model.validateProfile(base, "0b6c3a1e-0f1d-4c55-9d7e-6a0f0f9b2c11"), /profile type/);
  assert.throws(() => model.validateProfile({ ...base, habits: [{ id: "x", label: "X", group: "good", target: { direction: "min", percent: 0 }, weight: null }] }, "self"), /target/);
  assert.equal(model.slugForHabit("Açıq hava", ["acq-hava"]), "aciq-hava");
  assert.equal(model.slugForHabit("Sport", ["sport"]), "sport-2");
});

test("Firestore month documents become API months and skip invalid days", () => {
  const month = model.healthApiMonth({ id: "self_2026-02", profile_id: "self", month: "2026-02", revision: 3, d01: day(), d02: { score: 0 }, d30: day(), d31: "x" });
  assert.deepEqual(Object.keys(month.days), ["01"]);
  assert.throws(() => model.healthApiMonth({ id: "other_2026-02", profile_id: "self", month: "2026-02" }), /Invalid health month/);
  assert.equal(model.readHealthDay({ score: 12 }), null);
  assert.equal(model.isHealthDayField("d07"), true);
  assert.equal(model.isHealthDayField("d32"), false);
});

test("unwell days group into episodes, and family medicine counts as unwell", () => {
  const entries = new Map([
    ["2026-12-01", day({ score: 6, symptoms: ["Cough"], note: "Cough and fever" })], ["2026-12-02", day({ score: 7, temps: [{ time: "08:00", value: 38.2 }] })],
    ["2026-12-03", day()], ["2026-12-05", day({ doses: [{ time: "20:30", name: "Syrup" }] })], ["2026-12-06", day({ score: 8, symptoms: ["Cough"] })],
  ]);
  assert.equal(model.isUnwell(entries.get("2026-12-05"), "self"), false);
  assert.equal(model.isUnwell(entries.get("2026-12-05"), "family"), true);
  const list = model.episodes(entries, "2026-12-01", "2026-12-07", "family");
  assert.deepEqual(list.map((item) => [item.start, item.end, item.days.length, item.name]), [["2026-12-05", "2026-12-06", 2, "Cough"], ["2026-12-01", "2026-12-02", 2, "Cough and fever"]]);
  assert.deepEqual(model.ongoingEpisode(entries, "2026-12-07", "family"), { start: "2026-12-05", day: 3, name: "Cough" });
  assert.equal(model.ongoingEpisode(entries, "2026-12-07", "self").start, "2026-12-06");
});

test("targets, streaks, the habit index and sleep comparisons follow the spreadsheet's rules", () => {
  assert.deepEqual(model.targetStatus({ direction: "max", percent: 15 }, 0.1), { status: "good", label: "Within limit" });
  assert.deepEqual(model.targetStatus({ direction: "max", percent: 15 }, 0.14), { status: "attention", label: "Near limit" });
  assert.deepEqual(model.targetStatus({ direction: "max", percent: 15 }, 0.2), { status: "urgent", label: "Over limit" });
  assert.deepEqual(model.targetStatus({ direction: "min", percent: 18 }, 0.1), { status: "attention", label: "Below target" });
  const entries = new Map();
  for (let index = 0; index < 20; index++) {
    const date = model.addDays("2026-11-01", index);
    entries.set(date, day({ habits: index % 4 === 0 ? ["alcohol"] : index % 3 === 0 ? ["sport"] : [], sleep: { total: index % 4 === 1 ? 330 : 400 } }));
  }
  const rows = model.entriesBetween(entries, "2026-11-01", "2026-11-20");
  assert.deepEqual(model.habitShare(rows, "alcohol"), { count: 5, total: 20, share: 0.25 });
  assert.equal(model.weightedIndex(rows, [{ id: "alcohol", weight: 0.5 }, { id: "sport", weight: -0.3 }, { id: "yoga", weight: null }]), 1);
  assert.deepEqual(model.habitStreak(entries, "alcohol", "2026-11-01", "2026-11-25"), { start: "2026-11-18", days: 7, best: 7, everLogged: true });
  assert.deepEqual(model.sleepAfter(entries, "2026-11-01", "2026-11-20", "alcohol"), { nights: 5, difference: -70 });
  assert.deepEqual(model.yearlyShares(entries, "alcohol", "2026-12-07"), [{ year: 2026, share: 0.25, total: 20 }]);
});

test("periods, buckets and sleep text match what the dashboard shows", () => {
  assert.deepEqual(model.periodRange("30", "2026-12-07"), { from: "2026-11-08", to: "2026-12-07", days: 30, label: "last 30 days" });
  assert.deepEqual(model.periodRange("year", "2026-12-07", 1), { from: "2025-01-01", to: "2025-12-31", days: 365, label: "2025" });
  assert.equal(model.periodBuckets("90", "2026-12-07").length, 13);
  assert.deepEqual(model.periodBuckets("year", "2026-02-10").map((bucket) => [bucket.from, bucket.to]), [["2026-01-01", "2026-01-31"], ["2026-02-01", "2026-02-10"]]);
  assert.equal(model.parseSleepText("6h 05m"), 365);
  assert.equal(model.parseSleepText("6:05"), 365);
  assert.equal(model.parseSleepText(""), null);
  assert.ok(Number.isNaN(model.parseSleepText("about six")));
  assert.equal(model.formatMinutes(365), "6h 05m");
  assert.equal(model.percent(0.005), "0.5%");
});
