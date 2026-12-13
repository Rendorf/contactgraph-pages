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

test("dashboard entries skip malformed cached days and impossible dates", () => {
  const entries = model.entriesFor({ months: [
    { profile_id: "self", month: "2026-12", days: { "07": day(), "08": { score: 100 }, "32": day() } },
    { profile_id: "self", month: "2026-13", days: { "01": day() } },
    { profile_id: "other", month: "2026-12", days: { "06": day() } },
  ] }, "self");
  assert.deepEqual([...entries.keys()], ["2026-12-07"]);
  assert.equal(model.validHealthDate("2026-13-01"), false);
  assert.equal(model.validHealthDate("2026-02-30"), false);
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

test("a habit can count toward another for a full or half day, one level deep", () => {
  const base = { ...model.defaultProfile("self", "Me"), created_on: "2026-12-07" };
  const habits = [
    { id: "glass", label: "Glass", group: "limit", target: { direction: "max", percent: 15 }, weight: 0.5 },
    { id: "sip", label: "Sip", group: "limit", target: null, weight: null, counts_toward: { id: "glass", factor: 0.5 } },
    { id: "run", label: "Run", group: "good", target: null, weight: null },
  ];
  const profile = model.validateProfile({ ...base, habits }, "self");
  assert.deepEqual(profile.habits[1].counts_toward, { id: "glass", factor: 0.5 });
  assert.equal("counts_toward" in profile.habits[0], false);
  for (const [change, reason] of [
    [{ counts_toward: { id: "missing", factor: 1 } }, /not on the list/], [{ counts_toward: { id: "sip", factor: 1 } }, /not on the list/],
    [{ counts_toward: { id: "glass", factor: 0 } }, /part of a day/], [{ counts_toward: { id: "glass" } }, /counts toward/],
  ]) assert.throws(() => model.validateProfile({ ...base, habits: [habits[0], { ...habits[1], ...change }] }, "self"), reason);
  assert.throws(() => model.validateProfile({ ...base, habits: [...habits, { id: "drop", label: "Drop", group: "limit", target: null, weight: null, counts_toward: { id: "sip", factor: 1 } }] }, "self"), /itself counts toward/);

  const entries = new Map([["2025-03-01", day({ habits: ["glass"] })], ["2025-03-02", day({ habits: ["sip"] })], ["2025-03-03", day({ habits: ["glass", "sip"] })], ["2025-03-04", day()],
    ["2026-03-01", day({ habits: ["run"] })], ["2024-05-01", model.validateDay({ note: "notes only" })]]);
  const rows = model.entriesBetween(entries, "2025-03-01", "2025-03-04");
  assert.deepEqual(model.habitShare(rows, "glass", profile.habits), { count: 2.5, total: 4, share: 0.625 });
  assert.deepEqual(model.habitShare(rows, "glass"), { count: 2, total: 4, share: 0.5 });
  assert.equal(model.formatCount(2.5), "2.5");
  assert.equal(model.weightedIndex(rows, profile.habits.filter((habit) => habit.weight !== null), profile.habits), 1.3);
  assert.deepEqual(model.habitStreak(entries, "glass", "2025-03-01", "2025-03-05", profile.habits), { start: "2025-03-04", days: 1, best: 1, everLogged: true });
  // Before a habit is first logged there is no record to beat.
  assert.deepEqual(model.habitStreak(entries, "run", "2024-01-01", "2026-03-05"), { start: "2026-03-02", days: 3, best: 3, everLogged: true });
  // 2024 has notes but no habits, so it is not a 0% year; nor is any year before a habit's first log.
  assert.deepEqual(model.yearlyShares(entries, "glass", "2026-12-07", profile.habits).map((item) => [item.year, item.share]), [[2025, 0.625], [2026, 0]]);
  assert.deepEqual(model.yearlyShares(entries, "run", "2026-12-07", profile.habits).map((item) => item.year), [2026]);
  assert.equal(model.firstLogged(entries, "glass", profile.habits), "2025-03-01");
  assert.equal(model.firstLogged(entries, "missing", profile.habits), null);
  assert.deepEqual(model.yearlyScores(entries, "2026-12-07").map((item) => [item.year, item.average]), [[2025, 9], [2026, 9]]);
  assert.deepEqual(model.entryYears(entries), [2026, 2025, 2024]);
});

test("a dose may have no recorded time, but a given time must be valid", () => {
  assert.deepEqual(model.validateDay({ doses: [{ time: "", name: "Syrup" }] }).doses, [{ time: "", name: "Syrup" }]);
  assert.throws(() => model.validateDay({ doses: [{ time: "8:00", name: "Syrup" }] }), /HH:MM, or leave it empty/);
});

test("an earlier calendar year is a full period compared with the year before", () => {
  assert.deepEqual(model.periodRange("y2024", "2026-12-07"), { from: "2024-01-01", to: "2024-12-31", days: 366, label: "2024" });
  assert.deepEqual(model.periodRange("y2024", "2026-12-07", 1), { from: "2023-01-01", to: "2023-12-31", days: 365, label: "2023" });
  assert.deepEqual(model.periodRange("y2026", "2026-12-07"), model.periodRange("year", "2026-12-07"));
  assert.ok(model.isYearPeriod("y2019") && model.isYearPeriod("year") && !model.isYearPeriod("90"));
  const buckets = model.periodBuckets("y2024", "2026-12-07");
  assert.equal(buckets.length, 12);
  assert.deepEqual([buckets[1].from, buckets[1].to, buckets[11].to, buckets[11].long], ["2024-02-01", "2024-02-29", "2024-12-31", "Dec 2024"]);
});

test("monthly figures table counts days per month like the spreadsheet, with half-days, totals, averages and the index", () => {
  const habits = model.validateHabits([
    { id: "smoke", label: "Smoke", group: "limit", target: null, weight: 0.6 },
    { id: "drink", label: "Drink", group: "limit", target: null, weight: 0.5 },
    { id: "light", label: "Light drink", group: "limit", target: null, weight: null, counts_toward: { id: "drink", factor: 0.5 } },
    { id: "sport", label: "Sport", group: "good", target: null, weight: -0.3 },
  ]);
  const entries = new Map([
    ["2025-01-03", day({ habits: ["smoke", "sport"] })], ["2025-01-10", day({ habits: ["light"] })],
    ["2025-02-01", day({ habits: ["drink", "sport"] })], ["2025-02-02", day({ habits: ["sport"] })],
    ["2025-03-01", day({ note: "nothing counted" })],
    ["2026-01-05", day({ habits: ["drink"] })],
  ]);
  assert.deepEqual(model.yearMonths(2025, "2026-12-13").map((cell) => cell.label), ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]);
  assert.equal(model.yearMonths(2026, "2026-03-15").length, 3);
  assert.equal(model.yearMonths(2026, "2026-03-15")[2].to, "2026-03-15");
  assert.deepEqual(model.yearMonths(2027, "2026-03-15"), []);
  const weighted = habits.filter((habit) => habit.weight !== null);
  const table = model.monthlyTable(entries, habits, weighted, habits, 2025, "2026-12-13");
  assert.equal(table.months.length, 12);
  assert.deepEqual(table.columns.map((column) => column.habit.id), ["smoke", "drink", "light", "sport"]);
  assert.deepEqual(table.columns[1].values.slice(0, 3), [0.5, 1, 0]); // Jan: half a day from the light drink
  assert.deepEqual(table.columns[3].values.slice(0, 3), [1, 2, 0]);
  assert.equal(table.columns[3].total, 3);
  assert.equal(table.columns[3].average, 0.25);
  assert.equal(table.index[0], 0.6); // Jan: smoke 1 × 0.6 + drink ½ × 0.5 − sport 1 × 0.3 = 0.55, shown to one decimal like the Habit index card
  assert.equal(table.index[3], null); // April has no entries
  assert.equal(table.index[1], -0.1); // Feb: drink 0.5 − sport 2 × 0.3
  assert.equal(table.indexTotal, 0.5);
  assert.deepEqual(model.monthlyCounts(entries, 2026, "drink", "2026-02-10", habits), [1, 0]);
  assert.deepEqual(model.comparisonYears(entries), [2025, 2026]);
});

test("family medicine months count days given, per medicine and year", () => {
  const entries = new Map([
    ["2025-05-02", day({ doses: [{ time: "08:00", name: "Syrup A" }, { time: "20:00", name: "Syrup A" }] })],
    ["2025-05-03", day({ doses: [{ time: "08:00", name: "Syrup A" }, { time: "09:00", name: "Drops B" }] })],
    ["2026-01-09", day({ doses: [{ time: "", name: "Drops B" }] })],
  ]);
  assert.deepEqual(model.medicineNames(entries), ["Drops B", "Syrup A"]);
  assert.deepEqual(model.monthlyDoseDays(entries, 2025, "Syrup A", "2026-12-13")[4], 2); // May: two days, not three doses
  assert.deepEqual(model.monthlyDoseDays(entries, 2026, "Drops B", "2026-02-01"), [1, 0]);
});
