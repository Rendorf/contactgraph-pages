import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// B-134: congratulate selected contacts. The occasion is proposed from the nearest upcoming holiday, and the cards window saves, copies and marks messages through the existing draft routes only.
const datesSource = readFileSync(new URL("../app/holiday-dates.ts", import.meta.url), "utf8");
const code = ts.transpileModule(datesSource, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const dates = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const generator = readFileSync(new URL("../app/message-generator.tsx", import.meta.url), "utf8");

const yearly = (id, title, start, end = start) => ({ id, title, start_date: start, end_date: end, recurrence: ["RRULE:FREQ=YEARLY"] });
const once = (id, title, start, end = start) => ({ id, title, start_date: start, end_date: end, recurrence: [] });

test("the nearest upcoming occasion comes first; a yearly holiday that has passed moves to next year", () => {
  const today = new Date(2026, 11, 31, 15, 30);
  const holidays = [
    yearly("novruz", "Novruz", "2020-03-20", "2020-03-25"),
    yearly("new-year", "New Year", "2020-01-01", "2020-01-03"),
    yearly("solidarity", "Solidarity Day", "2020-12-31", "2021-01-01"),
    yearly("flag", "Flag Day", "2020-11-09", "2020-11-10"),
    once("old", "One-off 2025", "2025-05-01", "2025-05-02"),
    once("future", "Conference", "2027-02-10", "2027-02-11"),
  ];
  const rows = dates.upcomingHolidays(holidays, today);
  assert.deepEqual(rows.map((row) => row.holiday.id), ["solidarity", "new-year", "future", "novruz", "flag"]);
  assert.equal(rows[0].date.getFullYear(), 2026, "an occasion happening today is still proposed");
  assert.equal(rows.at(-1).date.getFullYear(), 2027, "Flag Day already passed this year");
  assert.ok(!rows.some((row) => row.holiday.id === "old"), "past one-off dates are never proposed");
  assert.equal(dates.daysUntilLabel(rows[0].date, today), "today");
  assert.equal(dates.daysUntilLabel(rows[1].date, today), "tomorrow");
  assert.equal(dates.daysUntilLabel(rows[3].date, today), "in 79 days");
  assert.deepEqual(dates.upcomingHolidays([], today), []);
});

test("Copy with details puts name, phone and email above the message and says what is missing", () => {
  assert.equal(dates.messageWithDetails("Əli Məmmədov", ["+994 50 000 00 00"], [], "Bayramınız mübarək!"),
    "Əli Məmmədov\nPhone: +994 50 000 00 00\nEmail: not recorded\n\nBayramınız mübarək!");
  assert.equal(dates.messageWithDetails("A", ["1", "2"], ["a@example.test"], "Hi"), "A\nPhone: 1, 2\nEmail: a@example.test\n\nHi");
});

test("Save all saves one card at a time and reports the ones that failed", async () => {
  const order = [];
  let running = 0;
  const result = await dates.saveEach([1, 2, 3, 4], async (key) => {
    running += 1;
    assert.equal(running, 1, "saves never overlap");
    await new Promise((resolve) => setTimeout(resolve, 1));
    order.push(key);
    running -= 1;
    if (key === 3) throw new Error("network");
  });
  assert.deepEqual(order, [1, 2, 3, 4]);
  assert.deepEqual(result, { saved: [1, 2, 4], failed: [3] });
  // The window keeps failed cards marked unsaved: only the saved ones leave dirtyIds.
  assert.match(generator, /saved\.forEach\(\(message\) => next\.delete\(message\.sequence\)\)/);
});

test("the cards window uses only the existing draft routes and keeps the recipient cap", () => {
  const routes = [...generator.matchAll(/fetch\((["`])([^"`]+)\1/g)].map((match) => match[2]);
  assert.deepEqual([...new Set(routes)].sort(), ["/api/ai-availability", "/api/holiday-messages", "/api/holiday-messages/${message.sequence}", "/api/holiday-messages/${sequence}", "/api/holidays", "/api/holidays/generate-messages", "/api/holidays/regenerate-message"].sort());
  assert.match(generator, /export const MAX_RECIPIENTS = 50;/);
  assert.match(generator, /\(initialContactIds \?\? \[\]\)\.slice\(0, MAX_RECIPIENTS\)/);
  // Per-card language is what Regenerate sends; the card's own occasion is used, not whatever is chosen later.
  assert.match(generator, /holiday_id: message\.holiday_id, language: cardLanguage, contact_id: message\.contact_id, guidance/);
  // Status and content go through the same PUT helper, which sends only the given fields.
  assert.match(generator, /putMessage\(message\.sequence, \{ status \}\)/);
  assert.match(generator, /putMessage\(message\.sequence, \{ content: message\.content \}\)/);
  // Closing with unsaved edits asks first; the drafts themselves are already saved.
  assert.match(generator, /Discard \$\{dirtyIds\.size\} unsaved edit/);
});

test("Contacts offers Congratulate only to people who manage drafts, online, for 1 to 50 selected contacts", () => {
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\{!offline && can\("drafts\.manage"\) && <Button variant="outline" size="sm" disabled=\{selectedIds\.size === 0 \|\| selectedIds\.size > MAX_RECIPIENTS\} onClick=\{\(\) => setCongratulateOpen\(true\)\}>/);
  assert.match(page, /can\("contacts\.delete"\) \|\| can\("drafts\.manage"\) \|\|/, "a drafts-only role can still select contacts");
  // Mounted only while open, so each opening starts with the current selection and fresh state.
  assert.match(page, /\{congratulateOpen && <CongratulateDialog contacts=\{contacts\} contactIds=\{\[\.\.\.selectedIds\]\}/);
});

test("the website's draft update accepts only the message text and the sent status", () => {
  const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
  const branch = api.slice(api.indexOf('const message = /^\\/api\\/holiday-messages\\/([^/]+)$/.exec(path);'));
  const put = branch.slice(branch.indexOf('if (method === "PUT")'), branch.indexOf("const updated"));
  assert.ok(put.includes('keys.some((key) => !["content", "status"].includes(key))'), "unknown fields are refused");
  assert.ok(put.includes("!keys.length"), "an empty update is refused");
  assert.ok(put.includes("!body.content.trim()") && put.includes("body.content.length > 10000"), "empty and oversized text are refused");
  assert.ok(put.includes('!["generated", "sent"].includes(body.status)'), "only the two statuses are accepted");
  assert.ok(put.includes('throw new Error("Invalid draft.")'));
});
