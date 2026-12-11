import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// B-051: one follow-up action set in Calendar and Follow-ups, and no reminder deleted without a confirmation.
const calendar = readFileSync(new URL("../app/calendar-module.tsx", import.meta.url), "utf8");
const followups = readFileSync(new URL("../app/followups-module.tsx", import.meta.url), "utf8");
const buttonTexts = (source) => [...source.matchAll(/<Button[^>]*>(?:<[A-Za-z0-9]+ \/>)?([^<{]+)<\/Button>/g)].map((match) => match[1].trim());

test("planned follow-ups read Done · Reschedule · Delete reminder · Open contact in both modules", () => {
  for (const [name, source] of [["calendar", calendar], ["followups", followups]]) {
    for (const label of ["Done", "Delete reminder", "Open contact", "Dismiss suggestion"]) assert.ok(source.includes(`>${label}</Button>`), `${name}: ${label}`);
    assert.ok(source.includes("'Reschedule'") || source.includes('"Reschedule"'), `${name}: Reschedule`);
    assert.ok(source.includes("'Snooze'") || source.includes('"Snooze"'), `${name}: Snooze`);
    for (const stale of ["Complete", "Dismiss", "Discard", "Set date", "Contact details"]) assert.ok(!buttonTexts(source).includes(stale), `${name} still shows ${stale}`);
  }
});

test("a reminder is deleted only from the confirmation dialog; dismissing a suggestion deletes nothing", () => {
  const calendarDelete = [...calendar.matchAll(/followup\('delete'\)/g)];
  const calendarAction = calendar.indexOf("<AlertDialogAction");
  assert.ok(calendarAction > 0, "calendar has a confirmation dialog");
  // One call deletes a planned reminder (inside the AlertDialogAction), the other dismisses a suggestion (guarded by selected.suggestion).
  assert.equal(calendarDelete.length, 2);
  assert.ok(calendarDelete.some((match) => match.index > calendarAction), "the reminder delete is inside the confirmation");
  const suggestionDismiss = calendar.slice(calendar.indexOf("selected.suggestion ? <Button"), calendarAction);
  assert.ok(suggestionDismiss.includes("Dismiss suggestion") && suggestionDismiss.includes("followup('delete')"));
  assert.ok(calendar.includes("Nothing is deleted until you confirm."));

  const followupsAction = followups.indexOf("<AlertDialogAction");
  assert.ok(followupsAction > 0, "follow-ups has a confirmation dialog");
  const deletes = [...followups.matchAll(/type: "delete"/g)];
  assert.equal(deletes.length, 1);
  assert.ok(deletes[0].index > followupsAction, "the reminder delete is inside the confirmation");
  assert.ok(followups.includes('type: "dismiss-suggestion"') && followups.includes("Nothing is deleted until you confirm."));
  for (const source of [calendar, followups]) assert.ok(source.includes(">Keep reminder</AlertDialogCancel>"));
});

test("actions stay behind followups.manage", () => {
  assert.ok(calendar.includes("can('followups.manage') && <>"));
  assert.ok(followups.includes('can("followups.manage") && <>'));
});
