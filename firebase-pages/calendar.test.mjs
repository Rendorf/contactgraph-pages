import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
const source = readFileSync(new URL('../app/calendar-model.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const { calendarEvents, attentionCount, todayInBaku, validDate, calendarWindowEvents, upcomingEvents, addMonths } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const empty = { actions: [], suggestions: [] };
test('Baku midnight, leap days and yearless birthdays', () => {
  assert.equal(todayInBaku(new Date('2026-11-11T20:00:00Z')), '2026-11-12');
  assert.equal(validDate('2027-02-29'), false);
  const people = [{ id: 'a', name: 'A', birthday: '--02-29' }, { id: 'b', name: 'B', birthday: '1980-02-28' }];
  assert.equal(calendarEvents(people, [], empty, [], '2027-01-01', '2027-12-31').length, 1);
  assert.equal(calendarEvents(people, [], empty, [], '2028-01-01', '2028-12-31').length, 2);
});
test('cross-year and multi-day holidays are one occurrence with an exclusive end', () => {
  const holiday = { id: 'h', title: 'Holiday', start_date: '2025-12-31', end_date: '2026-01-03', recurrence: ['RRULE:FREQ=YEARLY'] };
  const events = calendarEvents([], [holiday, holiday], empty, [], '2027-01-01', '2027-01-31');
  assert.equal(events.length, 1); assert.equal(events[0].id, 'holiday:h:2026-12-31');
  assert.equal(attentionCount(events, '2027-01-02'), 1); assert.equal(attentionCount(events, '2027-01-03'), 0);
});
test('outcomes only resolve that occurrence; reopening restores badge, drafting has no effect', () => {
  const c = [{ id: 'a', name: 'A', birthday: '--11-12' }];
  const state = { id: 'birthday:a:2026-11-12', status: 'handled', revision: 1 };
  const make = states => calendarEvents(c, [], empty, states, '2026-01-01', '2027-12-31');
  assert.equal(attentionCount(make([state]), '2026-11-12'), 0);
  assert.equal(attentionCount(make([state]), '2027-11-12'), 1);
  assert.equal(attentionCount(make([{ ...state, status: 'open', revision: 2 }]), '2026-11-12'), 1);
  assert.equal(attentionCount(make([{ ...state, status: 'no_action' }]), '2026-11-12'), 0);
  assert.equal(attentionCount(make([]), '2026-11-13'), 0);
});
test('overdue follow-ups survive month boundaries; future follow-ups are not counted', () => {
  const followups = { actions: [{ id: 'a', title: 'Call', contact_id: 'p', due_date: '2025-01-01' }, { id: 'b', title: 'Visit', contact_id: 'p', due_date: '2026-12-01' }], suggestions: [{ contact_id: 'q', due_date: '2026-11-12' }] };
  assert.equal(attentionCount(calendarEvents([], [], followups, [], '2026-01-01', '2026-12-31'), '2026-11-12'), 2);
});
test('explicit year holidays do not recur and malformed dates cannot roll over', () => {
  const h = [{ id: 'h', title: 'Holiday', start_date: '2026-11-12', end_date: '2026-11-13', recurrence: [] }];
  assert.equal(calendarEvents([], h, empty, [], '2027-01-01', '2027-12-31').length, 0);
  assert.equal(validDate('2026-04-31'), false);
});

test('upcoming spans year boundaries independently of the displayed month', () => {
  const people = [{ id: 'a', name: 'A', birthday: '--01-05' }];
  const holidays = [{ id: 'h', title: 'Holiday', start_date: '2026-01-02', end_date: '2026-01-03', recurrence: ['RRULE:FREQ=YEARLY'] }];
  const december = calendarWindowEvents(people, holidays, empty, [], '2026-12-20', '2026-12-01');
  const historical = calendarWindowEvents(people, holidays, empty, [], '2026-12-20', '2020-07-01');
  assert.deepEqual(upcomingEvents(december, '2026-12-20'), upcomingEvents(historical, '2026-12-20'));
  assert.deepEqual(upcomingEvents(december, '2026-12-20').map(e => e.date), ['2027-01-02', '2027-01-05']);
  assert.equal(upcomingEvents(december, '2026-12-20', 'birthday').length, 1);
  assert.equal(upcomingEvents(december, '2026-12-20', 'holiday').length, 1);
});
test('overlapping windows deduplicate events; overdue and out-of-range items stay out of upcoming', () => {
  const followups = { actions: [{ id: 'late', contact_id: 'a', title: 'Late', due_date: '2026-11-11' }, { id: 'future', contact_id: 'a', title: 'Future', due_date: '2030-01-01' }], suggestions: [] };
  const events = calendarWindowEvents([{ id: 'a', name: 'A', birthday: '--11-12' }], [], followups, [], '2026-11-12', '2030-01-01');
  assert.equal(events.filter(e => e.id === 'action:late').length, 1);
  assert.equal(events.filter(e => e.id === 'birthday:a:2026-11-12').length, 1);
  assert.ok(upcomingEvents(events, '2026-11-12').every(e => e.type === 'birthday'));
});
test('rolling twelve-month bounds clamp leap-day and include ongoing multi-day occasions', () => {
  assert.equal(addMonths('2028-02-29', 12), '2029-02-28');
  const h = [{ id: 'h', title: 'Holiday', start_date: '2026-12-31', end_date: '2027-01-03', recurrence: [] }];
  const events = calendarWindowEvents([], h, empty, [], '2027-01-01', '2027-01-01');
  assert.equal(upcomingEvents(events, '2027-01-01').length, 1);
  assert.equal(upcomingEvents(events, '2027-01-03').length, 0);
});
test('B-050: missed occasions are open birthdays and holidays from the last 14 days, never follow-ups, and never the badge', async () => {
  const { missedOccasions, MISSED_DAYS, needsAttention } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  assert.equal(MISSED_DAYS, 14);
  const today = '2026-12-11';
  const people = [{ id: 'y', name: 'Yesterday', birthday: '--12-10' }, { id: 'e', name: 'Edge', birthday: '--11-27' }, { id: 'o', name: 'Old', birthday: '--11-26' }, { id: 't', name: 'Today', birthday: '--12-11' }];
  const holidays = [{ id: 'h', title: 'Two days', start_date: '2026-12-08', end_date: '2026-12-10', recurrence: [] }];
  const followups = { actions: [{ id: 'a', title: 'Call', contact_id: 'y', due_date: '2026-12-01' }], suggestions: [] };
  const events = calendarWindowEvents(people, holidays, followups, [], today, today);
  const missed = missedOccasions(events, today);
  assert.deepEqual(missed.map(e => e.id), ['birthday:y:2026-12-10', 'holiday:h:2026-12-08', 'birthday:e:2026-11-27']);
  assert.ok(missed.every(e => !needsAttention(e, today)), 'missed rows are not attention rows');
  assert.equal(attentionCount(events, today), 2, 'badge = today birthday + overdue follow-up only');
  const handled = calendarWindowEvents(people, holidays, followups, [{ id: 'birthday:y:2026-12-10', status: 'handled', revision: 1 }, { id: 'holiday:h:2026-12-08', status: 'no_action', revision: 1 }], today, today);
  assert.deepEqual(missedOccasions(handled, today).map(e => e.id), ['birthday:e:2026-11-27']);
  assert.deepEqual(missedOccasions(events, today, 1).map(e => e.id), ['birthday:y:2026-12-10']);
  assert.equal(missedOccasions([], today).length, 0);
});
test('B-050: the Today window reaches 14 days back even on the first of a month, and upcoming is unchanged', async () => {
  const { missedOccasions } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const people = [{ id: 'a', name: 'A', birthday: '--11-17' }, { id: 'b', name: 'B', birthday: '--11-16' }];
  const events = calendarWindowEvents(people, [], empty, [], '2026-12-01', '2026-12-01');
  assert.deepEqual(missedOccasions(events, '2026-12-01').map(e => e.id), ['birthday:a:2026-11-17']);
  assert.deepEqual(upcomingEvents(events, '2026-12-01').map(e => e.date), ['2027-11-16', '2027-11-17']);
});
