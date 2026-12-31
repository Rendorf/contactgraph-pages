// Pure helpers for holiday dates and the message cards window (B-134). No imports, so tests can load this file directly.
export type HolidayDates = { id: string; title: string; start_date: string; end_date: string; recurrence: string[] };
export type HolidayOccurrence<T extends HolidayDates> = { holiday: T; date: Date; past: boolean };

const DAY = 86_400_000;
export const localDate = (value: string) => new Date(`${value}T00:00:00`);
const isYearly = (holiday: HolidayDates) => holiday.recurrence.some((value) => value.includes("FREQ=YEARLY"));
const durationDays = (holiday: HolidayDates) => Math.max(1, Math.round((localDate(holiday.end_date).getTime() - localDate(holiday.start_date).getTime()) / DAY));

export const occurrenceStart = (holiday: HolidayDates, year: number) => {
  const original = localDate(holiday.start_date);
  return isYearly(holiday) ? new Date(year, original.getMonth(), original.getDate()) : original;
};

export const occursOn = (holiday: HolidayDates, date: Date) => {
  const start = occurrenceStart(holiday, date.getFullYear());
  const end = new Date(start); end.setDate(end.getDate() + durationDays(holiday));
  return date >= start && date < end;
};

/** The current or next occurrence. A yearly holiday that has ended this year moves to next year; a one-off date that has ended is `past`. */
export function nextOccurrence<T extends HolidayDates>(holiday: T, today: Date): HolidayOccurrence<T> {
  const recurring = isYearly(holiday);
  let date = recurring ? occurrenceStart(holiday, today.getFullYear()) : localDate(holiday.start_date);
  const end = new Date(date); end.setDate(end.getDate() + durationDays(holiday));
  if (recurring && end <= today) date = occurrenceStart(holiday, today.getFullYear() + 1);
  return { holiday, date, past: !recurring && end <= today };
}

/** Every holiday that is not past, nearest first (ties by title). The first one is the proposed occasion. */
export function upcomingHolidays<T extends HolidayDates>(holidays: T[], today: Date): HolidayOccurrence<T>[] {
  const day = new Date(today); day.setHours(0, 0, 0, 0);
  return holidays.map((holiday) => nextOccurrence(holiday, day)).filter((row) => !row.past)
    .sort((a, b) => a.date.getTime() - b.date.getTime() || a.holiday.title.localeCompare(b.holiday.title));
}

export function daysUntilLabel(date: Date, today: Date) {
  const day = new Date(today); day.setHours(0, 0, 0, 0);
  const days = Math.round((date.getTime() - day.getTime()) / DAY);
  return days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

/** Clipboard text for "Copy with details": name, phone and email, a blank line, then the message. */
export function messageWithDetails(name: string, phones: string[], emails: string[], content: string) {
  return [name, `Phone: ${phones.filter(Boolean).join(", ") || "not recorded"}`, `Email: ${emails.filter(Boolean).join(", ") || "not recorded"}`, "", content].join("\n");
}

/** Saves the unsaved cards one at a time, so the Hermes write queue sees one write at a time. A failure does not stop the others. */
export async function saveEach<K>(keys: K[], save: (key: K) => Promise<void>) {
  const saved: K[] = [];
  const failed: K[] = [];
  for (const key of keys) {
    try { await save(key); saved.push(key); } catch { failed.push(key); }
  }
  return { saved, failed };
}
