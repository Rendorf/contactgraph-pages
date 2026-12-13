/**
 * Private health log (B-104): shared types, validation and dashboard calculations.
 *
 * The same validation runs in the private DuckDB module (`scripts/health_log.py`)
 * and the three-way sync. Vocabulary (habit names, supplements, medicines) is
 * user data stored with each person, so nothing personal lives in this file.
 */

export type HealthGroup = "good" | "limit" | "private";
export type HealthTarget = { direction: "min" | "max"; percent: number };
/** A habit that also counts toward another one, for a full day (1) or part of a day (for example 0.5). */
export type HealthLink = { id: string; factor: number };
export type HealthHabit = { id: string; label: string; group: HealthGroup; target: HealthTarget | null; weight: number | null; counts_toward?: HealthLink };
export type HealthKind = "self" | "family";
export type HealthProfile = {
  id: string; name: string; kind: HealthKind; contact_id: string | null;
  habits: HealthHabit[]; supplements: string[]; medicines: string[]; symptoms: string[];
  created_on: string; revision?: number;
};
export type HealthSleep = { total: number; deep: number | null; rem: number | null; score: number | null };
export type HealthTemp = { time: string; value: number };
/** time is HH:MM, or "" when it was not recorded. */
export type HealthDose = { time: string; name: string };
export type HealthDay = {
  score: number | null; supplements: string[]; habits: string[]; symptoms: string[]; note: string;
  sleep: HealthSleep | null; temps: HealthTemp[]; doses: HealthDose[];
};
export type HealthMonth = { id: string; profile_id: string; month: string; days: Record<string, HealthDay> };
export type HealthView = { today: string; profiles: HealthProfile[]; months: HealthMonth[] };
/** "year" is the current year; "y2024" is one earlier calendar year. */
export type HealthPeriod = "30" | "90" | "year" | `y${number}`;

export const HEALTH_MAX_PROFILES = 12;
export const HEALTH_DAY_FIELDS = ["score", "supplements", "habits", "symptoms", "note", "sleep", "temps", "doses"] as const;
export const HEALTH_PROFILE_FIELDS = ["name", "kind", "contact_id", "habits", "supplements", "medicines", "symptoms", "created_on"] as const;
export const FEVER = 37.5;
const PROFILE_ID = /^(?:self|[A-Za-z0-9-]{8,64})$/;
const CONTACT_ID = /^[A-Za-z0-9_-]{1,200}$/;
const HABIT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MONTH = /^[0-9]{4}-(?:0[1-9]|1[0-2])$/;
const TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const DAY_FIELD = /^d(0[1-9]|[12][0-9]|3[01])$/;
const DAY_MS = 86_400_000;
type Json = Record<string, unknown>;

export const isHealthProfileId = (value: unknown): value is string => typeof value === "string" && PROFILE_ID.test(value);
export const healthMonthId = (profileId: string, month: string) => `${profileId}_${month}`;
export const healthDayField = (day: string) => `d${day.slice(8, 10)}`;
export const validHealthDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
export const addDays = (day: string, count: number) => new Date(Date.parse(`${day}T12:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / DAY_MS);
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

/** Stable JSON with sorted keys, matching Python's json.dumps(sort_keys=True) for this data. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}

function text(value: unknown, label: string, maximum: number) {
  if (typeof value !== "string") throw new Error(`${label} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > maximum) throw new Error(`${label} must contain 1 to ${maximum} characters.`);
  return trimmed;
}

function textList(value: unknown, label: string, maxItems: number, maxLength: number) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > maxItems) throw new Error(`Use at most ${maxItems} ${label}.`);
  const result: string[] = [];
  for (const item of value) {
    const entry = text(item, label[0].toUpperCase() + label.slice(1), maxLength);
    if (result.includes(entry)) throw new Error(`Remove the repeated ${label.endsWith("s") ? label.slice(0, -1) : label} “${entry}”.`);
    result.push(entry);
  }
  return result;
}

function minutes(value: unknown, label: string, optional: boolean) {
  if (value == null && optional) return null;
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 1440) throw new Error(`${label} must be a whole number of minutes from 0 to 1440.`);
  return Number(value);
}

export function validateSleep(value: unknown): HealthSleep | null {
  if (value == null) return null;
  if (!isObject(value) || Object.keys(value).some((key) => !["total", "deep", "rem", "score"].includes(key))) throw new Error("Sleep contains unsupported fields.");
  const total = minutes(value.total, "Total sleep", false)!;
  if (total < 1) throw new Error("Enter total sleep, or leave sleep empty.");
  const score = value.score ?? null;
  if (score !== null && (!Number.isInteger(score) || Number(score) < 0 || Number(score) > 100)) throw new Error("Sleep score must be a whole number from 0 to 100.");
  return { total, deep: minutes(value.deep, "Deep sleep", true), rem: minutes(value.rem, "REM sleep", true), score: score as number | null };
}

export function validateDay(value: unknown): HealthDay {
  if (!isObject(value) || Object.keys(value).some((key) => !(HEALTH_DAY_FIELDS as readonly string[]).includes(key))) throw new Error("Health entry contains unsupported fields.");
  const score = value.score ?? null;
  if (score !== null && (!Number.isInteger(score) || Number(score) < 1 || Number(score) > 10)) throw new Error("Choose a score from 1 to 10.");
  const habits = value.habits ?? [];
  if (!Array.isArray(habits) || habits.length > 40 || habits.some((item) => typeof item !== "string" || !HABIT_ID.test(item)) || new Set(habits).size !== habits.length) throw new Error("Choose valid habits.");
  const note = value.note ?? "";
  if (typeof note !== "string" || note.length > 2000) throw new Error("Keep the note under 2000 characters.");
  const temps = value.temps ?? [];
  if (!Array.isArray(temps) || temps.length > 24) throw new Error("Use at most 24 temperature readings a day.");
  const doses = value.doses ?? [];
  if (!Array.isArray(doses) || doses.length > 40) throw new Error("Use at most 40 medicine doses a day.");
  const day: HealthDay = {
    score: score as number | null,
    supplements: textList(value.supplements, "supplements", 40, 80),
    habits: [...habits as string[]],
    symptoms: textList(value.symptoms, "symptoms", 30, 60),
    note: note.trim(),
    sleep: validateSleep(value.sleep),
    temps: temps.map((item) => {
      if (!isObject(item) || Object.keys(item).sort().join() !== "time,value") throw new Error("Each temperature needs a time and a value.");
      if (typeof item.time !== "string" || !TIME.test(item.time)) throw new Error("Enter the temperature time as HH:MM.");
      if (!isNumber(item.value) || item.value < 34 || item.value > 43) throw new Error("Enter a temperature from 34 to 43 °C.");
      return { time: item.time, value: round(item.value, 1) };
    }),
    doses: doses.map((item) => {
      if (!isObject(item) || Object.keys(item).sort().join() !== "name,time") throw new Error("Each dose needs a time and a medicine.");
      if (typeof item.time !== "string" || (item.time !== "" && !TIME.test(item.time))) throw new Error("Enter the dose time as HH:MM, or leave it empty.");
      return { time: item.time, name: text(item.name, "Medicine", 80) };
    }),
  };
  if (day.score === null && !day.supplements.length && !day.habits.length && !day.symptoms.length && !day.note && !day.sleep && !day.temps.length && !day.doses.length)
    throw new Error("This day is empty. Choose a score or add details.");
  return day;
}

export function validateHabits(value: unknown): HealthHabit[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 40) throw new Error("Use at most 40 habits.");
  const seen = new Set<string>();
  const habits = value.map((item): HealthHabit => {
    if (!isObject(item) || Object.keys(item).some((key) => !["id", "label", "group", "target", "weight", "counts_toward"].includes(key))) throw new Error("Habit contains unsupported fields.");
    if (typeof item.id !== "string" || !HABIT_ID.test(item.id) || seen.has(item.id)) throw new Error("Each habit needs a unique short ID.");
    seen.add(item.id);
    if (!["good", "limit", "private"].includes(String(item.group))) throw new Error("Choose a habit group.");
    let target: HealthTarget | null = null;
    if (item.target != null) {
      const raw = item.target;
      if (!isObject(raw) || Object.keys(raw).sort().join() !== "direction,percent" || !["min", "max"].includes(String(raw.direction))) throw new Error("A habit target needs a direction and a percentage.");
      if (!isNumber(raw.percent) || raw.percent <= 0 || raw.percent > 100) throw new Error("Set a target from 0.1% to 100%.");
      target = { direction: raw.direction as "min" | "max", percent: round(raw.percent, 1) };
    }
    let weight: number | null = null;
    if (item.weight != null) {
      if (!isNumber(item.weight) || item.weight < -10 || item.weight > 10) throw new Error("Set an index weight from −10 to 10.");
      weight = round(item.weight, 2);
    }
    const habit: HealthHabit = { id: item.id, label: text(item.label, "Habit name", 60), group: item.group as HealthGroup, target, weight };
    if (item.counts_toward != null) {
      const link = item.counts_toward;
      if (!isObject(link) || Object.keys(link).sort().join() !== "factor,id" || typeof link.id !== "string" || !HABIT_ID.test(link.id)) throw new Error(`Choose which habit “${habit.label}” counts toward.`);
      if (!isNumber(link.factor) || link.factor <= 0 || link.factor > 1) throw new Error(`“${habit.label}” must count as a part of a day from 0.01 to 1.`);
      habit.counts_toward = { id: link.id, factor: round(link.factor, 2) };
    }
    return habit;
  });
  const byId = new Map(habits.map((habit) => [habit.id, habit]));
  for (const habit of habits) {
    if (!habit.counts_toward) continue;
    const parent = byId.get(habit.counts_toward.id);
    if (!parent || parent.id === habit.id) throw new Error(`“${habit.label}” counts toward a habit that is not on the list.`);
    if (parent.counts_toward) throw new Error(`“${habit.label}” counts toward “${parent.label}”, which itself counts toward another habit. Link it to the main habit instead.`);
  }
  return habits;
}

export function validateProfile(value: unknown, id: string): HealthProfile {
  if (!isHealthProfileId(id)) throw new Error("Invalid health profile.");
  if (!isObject(value) || Object.keys(value).some((key) => key !== "id" && key !== "revision" && !(HEALTH_PROFILE_FIELDS as readonly string[]).includes(key))) throw new Error("Health profile contains unsupported fields.");
  const kind = value.kind;
  if ((kind !== "self" && kind !== "family") || (kind === "self") !== (id === "self")) throw new Error("Invalid health profile type.");
  const contactId = value.contact_id ?? null;
  if (contactId !== null && (typeof contactId !== "string" || !CONTACT_ID.test(contactId))) throw new Error("Choose a valid person.");
  if (!validHealthDate(value.created_on)) throw new Error("Enter a valid date.");
  return {
    id, name: text(value.name, "Name", 80), kind, contact_id: contactId as string | null,
    habits: validateHabits(value.habits),
    supplements: textList(value.supplements, "supplements", 60, 80),
    medicines: textList(value.medicines, "medicines", 40, 80),
    symptoms: textList(value.symptoms, "symptoms", 30, 60),
    created_on: value.created_on,
  };
}

/** A stored day, or null when it is missing or invalid (Firestore rules check structure only). */
export function readHealthDay(value: unknown): HealthDay | null {
  if (value == null) return null;
  try { return validateDay(value); } catch { return null; }
}

export const isHealthDayField = (field: string) => DAY_FIELD.test(field);

/** Firestore month document → API month (days keyed "01"…"31"). Invalid days are skipped, not fatal. */
export function healthApiMonth(record: Json): HealthMonth {
  const profileId = String(record.profile_id), month = String(record.month);
  if (!isHealthProfileId(profileId) || !MONTH.test(month) || record.id !== healthMonthId(profileId, month)) throw new Error("Invalid health month.");
  const days: Record<string, HealthDay> = {};
  for (const [field, value] of Object.entries(record).sort(([a], [b]) => a.localeCompare(b))) {
    const match = DAY_FIELD.exec(field);
    const day = match && validHealthDate(`${month}-${match[1]}`) ? readHealthDay(value) : null;
    if (match && day) days[match[1]] = day;
  }
  return { id: healthMonthId(profileId, month), profile_id: profileId, month, days };
}

/** Only the profile fields a client may send; system fields are dropped. */
export function healthProfileInput(value: unknown): Json {
  if (!isObject(value)) throw new Error("Invalid health profile.");
  return Object.fromEntries(Object.entries(value).filter(([key]) => key === "id" || (HEALTH_PROFILE_FIELDS as readonly string[]).includes(key)));
}

export const sortHealthProfiles = (profiles: HealthProfile[]) => [...profiles].sort((a, b) =>
  Number(a.kind !== "self") - Number(b.kind !== "self") || a.created_on.localeCompare(b.created_on) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id));

export function slugForHabit(label: string, existing: string[]) {
  const base = label.toLowerCase().replace(/ı/g, "i").replace(/ə/g, "e").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "habit";
  let candidate = base, index = 2;
  while (existing.includes(candidate)) candidate = `${base.slice(0, 30)}-${index++}`;
  return candidate;
}

const habit = (label: string, group: HealthGroup, target: HealthTarget | null = null, weight: number | null = null): HealthHabit =>
  ({ id: slugForHabit(label, []), label, group, target, weight });

/** Neutral starting lists; each person edits their own afterwards. */
export function defaultProfile(kind: HealthKind, name: string, contactId: string | null = null): Omit<HealthProfile, "id" | "created_on"> {
  return kind === "self" ? {
    name, kind, contact_id: contactId,
    habits: [habit("Sport", "good", { direction: "min", percent: 18 }, -0.3), habit("Yoga", "good"), habit("Meditation", "good"), habit("Fasting", "good"),
      habit("Alcohol", "limit", { direction: "max", percent: 15 }, 0.5), habit("Smoking", "limit", { direction: "max", percent: 10 }, 0.6), habit("Sugar", "limit"), habit("Coffee", "limit")],
    supplements: ["Vitamin D", "Omega-3", "Magnesium", "Zinc", "Creatine"],
    medicines: [],
    symptoms: ["Cold", "Cough", "Runny nose", "Fever", "Headache", "Stomach upset", "Allergy", "Pain", "Poor sleep", "Low mood"],
  } : {
    name, kind, contact_id: contactId, habits: [], supplements: [],
    medicines: ["Paracetamol syrup", "Ibuprofen syrup", "Inhaler", "Antihistamine drops", "Saline spray"],
    symptoms: ["Cough", "Runny nose", "Fever", "Headache", "Stomach upset", "Allergy", "Pain", "Rash"],
  };
}

export const emptyDay = (): HealthDay => ({ score: null, supplements: [], habits: [], symptoms: [], note: "", sleep: null, temps: [], doses: [] });

export function entriesFor(view: Pick<HealthView, "months">, profileId: string) {
  const map = new Map<string, HealthDay>();
  for (const month of view.months) {
    if (!month || month.profile_id !== profileId || typeof month.month !== "string" || !month.days || typeof month.days !== "object" || Array.isArray(month.days)) continue;
    for (const [day, entry] of Object.entries(month.days)) {
      const date = `${month.month}-${day}`;
      if (!validHealthDate(date)) continue;
      const clean = readHealthDay(entry);
      if (clean) map.set(date, clean);
    }
  }
  return map;
}

export const maxTemp = (day: HealthDay) => day.temps.reduce((top, item) => Math.max(top, item.value), 0);

/** Unwell: a symptom, a temperature of 37.5 °C or more, a score under 8, or (family) any medicine given. */
export function isUnwell(day: HealthDay | undefined | null, kind: HealthKind) {
  if (!day) return false;
  return day.symptoms.length > 0 || maxTemp(day) >= FEVER || (day.score !== null && day.score < 8) || (kind === "family" && day.doses.length > 0);
}

export type HealthEpisode = { start: string; end: string; days: Array<{ date: string; entry: HealthDay }>; name: string };

/** The first note in an unwell run, else its first symptoms. */
function episodeName(days: HealthDay[], fallback: string) {
  const note = days.find((day) => day.note.trim())?.note.trim().split("\n")[0].slice(0, 60);
  return note || days.find((day) => day.symptoms.length)?.symptoms.join(", ") || fallback;
}

export function episodes(entries: Map<string, HealthDay>, from: string, to: string, kind: HealthKind) {
  const output: HealthEpisode[] = [];
  let current: HealthEpisode | null = null;
  const close = () => { if (current) { current.name = episodeName(current.days.map((item) => item.entry), "Felt unwell"); output.push(current); current = null; } };
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const entry = entries.get(day);
    if (entry && isUnwell(entry, kind)) {
      if (!current) current = { start: day, end: day, days: [], name: "" };
      current.end = day; current.days.push({ date: day, entry });
    } else close();
  }
  close();
  return output.reverse();
}

/** The unwell run that includes the day before `day`, for "Cough since Sat · day 3". */
export function ongoingEpisode(entries: Map<string, HealthDay>, day: string, kind: HealthKind) {
  let start = addDays(day, -1);
  if (!isUnwell(entries.get(start), kind)) return null;
  while (isUnwell(entries.get(addDays(start, -1)), kind)) start = addDays(start, -1);
  const run: HealthDay[] = [];
  for (let date = start; date < day; date = addDays(date, 1)) run.push(entries.get(date)!);
  return { start, day: daysBetween(start, day) + 1, name: episodeName(run, "Unwell") };
}

export const isYearPeriod = (period: HealthPeriod) => period === "year" || period.startsWith("y");
const periodYear = (period: HealthPeriod, today: string) => period === "year" ? Number(today.slice(0, 4)) : Number(period.slice(1));

export function periodRange(period: HealthPeriod, today: string, shift = 0) {
  if (isYearPeriod(period)) {
    const current = Number(today.slice(0, 4)), year = periodYear(period, today) - shift;
    const from = `${year}-01-01`, to = year >= current ? today : `${year}-12-31`;
    return { from, to, days: daysBetween(from, to) + 1, label: year >= current ? "this year" : String(year) };
  }
  const days = Number(period);
  const to = addDays(today, -shift * days);
  return { from: addDays(to, -(days - 1)), to, days, label: `last ${days} days` };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDate = (day: string) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

export function periodBuckets(period: HealthPeriod, today: string) {
  if (isYearPeriod(period)) {
    const number = periodYear(period, today), year = String(number), current = number >= Number(today.slice(0, 4));
    return Array.from({ length: current ? Number(today.slice(5, 7)) : 12 }, (_, index) => {
      const month = String(index + 1).padStart(2, "0");
      const from = `${year}-${month}-01`;
      const last = addDays(index === 11 ? `${number + 1}-01-01` : `${year}-${String(index + 2).padStart(2, "0")}-01`, -1);
      return { from, to: last < today ? last : today, label: MONTHS[index], long: `${MONTHS[index]} ${year}` };
    });
  }
  const weeks = period === "30" ? 5 : 13;
  return Array.from({ length: weeks }, (_, index) => {
    const to = addDays(today, -(weeks - 1 - index) * 7), from = addDays(to, -6);
    return { from, to, label: shortDate(from), long: `${shortDate(from)} – ${shortDate(to)}` };
  });
}

export function entriesBetween(entries: Map<string, HealthDay>, from: string, to: string) {
  const output: Array<{ date: string; entry: HealthDay }> = [];
  for (let day = from; day <= to; day = addDays(day, 1)) { const entry = entries.get(day); if (entry) output.push({ date: day, entry }); }
  return output;
}

/**
 * How much one day counts for a habit: 1 when the habit itself is logged, otherwise the largest
 * share of a habit that counts toward it (for example ½ for a small drink), otherwise 0.
 */
export function habitCounter(habits: HealthHabit[], habitId: string) {
  const parts = habits.flatMap((habit) => habit.counts_toward?.id === habitId ? [{ id: habit.id, factor: habit.counts_toward.factor }] : []);
  return (entry: HealthDay | null | undefined) => {
    if (!entry) return 0;
    if (entry.habits.includes(habitId)) return 1;
    let best = 0;
    for (const part of parts) if (part.factor > best && entry.habits.includes(part.id)) best = part.factor;
    return best;
  };
}

/** Day counts with ½-days shown as "33.5". */
export const formatCount = (value: number) => Number.isInteger(value) ? String(value) : String(round(value, 1));

export function habitShare(rows: Array<{ entry: HealthDay }>, habitId: string, habits: HealthHabit[] = []) {
  const value = habitCounter(habits, habitId);
  const count = round(rows.reduce((sum, row) => sum + value(row.entry), 0), 2);
  return { count, total: rows.length, share: rows.length ? count / rows.length : 0 };
}

export type TargetStatus = "good" | "attention" | "urgent";
export function targetStatus(target: HealthTarget, share: number): { status: TargetStatus; label: string } {
  const goal = target.percent / 100;
  if (target.direction === "min") return share >= goal ? { status: "good", label: "On track" } : { status: "attention", label: "Below target" };
  if (share <= goal * 0.8) return { status: "good", label: "Within limit" };
  if (share <= goal) return { status: "attention", label: "Near limit" };
  return { status: "urgent", label: "Over limit" };
}

/**
 * Days since each habit was last logged, with the longest gap in the window. Today counts once it is over.
 * Gaps before the habit was first logged are not records: it was not being tracked yet.
 */
export function habitStreak(entries: Map<string, HealthDay>, habitId: string, from: string, today: string, habits: HealthHabit[] = []) {
  const value = habitCounter(habits, habitId);
  let last: string | null = null, best = 0, run = 0;
  for (let day = from; day <= today; day = addDays(day, 1)) {
    if (value(entries.get(day)) > 0) { last = day; run = 0; }
    else if (day < today && last !== null) best = Math.max(best, ++run);
  }
  const start = last ? addDays(last, 1) : from;
  return { start, days: Math.max(0, daysBetween(start, today)), best, everLogged: last !== null };
}

/** Σ weight × days, where linked habits add their part of a day (as in the spreadsheet's coefficient). */
export function weightedIndex(rows: Array<{ entry: HealthDay }>, habits: HealthHabit[], all: HealthHabit[] = habits) {
  const weighted = habits.filter((item) => item.weight !== null);
  if (!rows.length || !weighted.length) return null;
  return round(weighted.reduce((sum, item) => { const value = habitCounter(all, item.id); return sum + item.weight! * rows.reduce((total, row) => total + value(row.entry), 0); }, 0), 1);
}

/** Average sleep after days with a habit versus after other logged days. */
export function sleepAfter(entries: Map<string, HealthDay>, from: string, to: string, habitId: string, habits: HealthHabit[] = []) {
  const value = habitCounter(habits, habitId);
  const after: number[] = [], other: number[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const sleep = entries.get(day)?.sleep, previous = entries.get(addDays(day, -1));
    if (!sleep || !previous) continue;
    (value(previous) > 0 ? after : other).push(sleep.total);
  }
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  return { nights: after.length, difference: after.length >= 3 && other.length >= 3 ? Math.round(mean(after) - mean(other)) : null };
}

/** The first day a habit (or a habit that counts toward it) was logged, or null. */
export function firstLogged(entries: Map<string, HealthDay>, habitId: string, habits: HealthHabit[] = []) {
  const value = habitCounter(habits, habitId);
  let first: string | null = null;
  for (const [day, entry] of entries) if ((first === null || day < first) && value(entry) > 0) first = day;
  return first;
}

/**
 * Share of logged days with a habit in each year, from the year it was first logged. Years before
 * that, and years of notes without any habits, say nothing about it and are left out rather than shown as 0%.
 */
export function yearlyShares(entries: Map<string, HealthDay>, habitId: string, today: string, habits: HealthHabit[] = []) {
  const value = habitCounter(habits, habitId);
  const years = new Map<number, { count: number; total: number; tracked: boolean }>();
  for (const [day, entry] of entries) {
    if (day > today) continue;
    const year = Number(day.slice(0, 4));
    const item = years.get(year) ?? { count: 0, total: 0, tracked: false };
    item.total++; item.count += value(entry); if (entry.habits.length) item.tracked = true;
    years.set(year, item);
  }
  const first = [...years.entries()].filter(([, item]) => item.count > 0).reduce((low, [year]) => Math.min(low, year), Infinity);
  return [...years.entries()].filter(([year, item]) => item.tracked && year >= first).sort(([a], [b]) => a - b).map(([year, item]) => ({ year, share: item.count / item.total, total: item.total }));
}

/** Average wellbeing score in each year that has at least one score. */
export function yearlyScores(entries: Map<string, HealthDay>, today: string) {
  const years = new Map<number, { sum: number; count: number }>();
  for (const [day, entry] of entries) {
    if (day > today || entry.score == null) continue;
    const year = Number(day.slice(0, 4)), item = years.get(year) ?? { sum: 0, count: 0 };
    item.sum += entry.score; item.count++; years.set(year, item);
  }
  return [...years.entries()].sort(([a], [b]) => a - b).map(([year, item]) => ({ year, average: item.sum / item.count, total: item.count }));
}

/** Years with any entry, newest first. */
export const entryYears = (entries: Map<string, HealthDay>) => [...new Set([...entries.keys()].map((day) => Number(day.slice(0, 4))))].sort((a, b) => b - a);

/* ---------- Spreadsheet-style monthly figures (B-118) ---------- */
export type HealthMonthCell = { month: number; from: string; to: string; label: string; long: string };

/** The calendar months of a year that have started by `today`, each clipped to today. */
export function yearMonths(year: number, today: string): HealthMonthCell[] {
  const current = Number(today.slice(0, 4));
  if (year > current) return [];
  const count = year === current ? Number(today.slice(5, 7)) : 12;
  return Array.from({ length: count }, (_, index) => {
    const from = `${year}-${String(index + 1).padStart(2, "0")}-01`;
    const last = addDays(index === 11 ? `${year + 1}-01-01` : `${year}-${String(index + 2).padStart(2, "0")}-01`, -1);
    return { month: index + 1, from, to: last < today ? last : today, label: MONTHS[index], long: `${MONTHS[index]} ${year}` };
  });
}

/** Days with a habit in each started month of a year (½-days from linked habits included), as the spreadsheet's monthly table counts them. */
export function monthlyCounts(entries: Map<string, HealthDay>, year: number, habitId: string, today: string, habits: HealthHabit[] = []) {
  return yearMonths(year, today).map((cell) => habitShare(entriesBetween(entries, cell.from, cell.to), habitId, habits).count);
}

export type HealthMonthlyTable = {
  months: HealthMonthCell[];
  columns: Array<{ habit: HealthHabit; values: number[]; total: number; average: number }>;
  index: Array<number | null>; indexTotal: number | null; indexAverage: number | null;
};

/**
 * The spreadsheet's "Analysis" table for one year: a row per started month, a column per habit with
 * day counts, the weighted index per month, and Total and Average (per started month) figures.
 */
export function monthlyTable(entries: Map<string, HealthDay>, columns: HealthHabit[], weighted: HealthHabit[], all: HealthHabit[], year: number, today: string): HealthMonthlyTable {
  const months = yearMonths(year, today);
  const rows = months.map((cell) => entriesBetween(entries, cell.from, cell.to));
  const table = columns.map((habit) => {
    const values = rows.map((list) => habitShare(list, habit.id, all).count);
    const total = round(values.reduce((sum, value) => sum + value, 0), 2);
    return { habit, values, total, average: months.length ? round(total / months.length, 2) : 0 };
  });
  const index = rows.map((list) => weightedIndex(list, weighted, all));
  const real = index.filter((value): value is number => value != null);
  const indexTotal = real.length ? round(real.reduce((sum, value) => sum + value, 0), 2) : null;
  return { months, columns: table, index, indexTotal, indexAverage: indexTotal == null ? null : round(indexTotal / months.length, 2) };
}

/** Medicine names across every entry, by the number of days each was given, most first. */
export function medicineNames(entries: Map<string, HealthDay>) {
  const days = new Map<string, number>();
  for (const entry of entries.values()) for (const name of new Set(entry.doses.map((dose) => dose.name))) days.set(name, (days.get(name) ?? 0) + 1);
  return [...days.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}

/** Days a medicine was given in each started month of a year, as the spreadsheet's "Spasm Analysis" sheet counts them. */
export function monthlyDoseDays(entries: Map<string, HealthDay>, year: number, name: string, today: string) {
  return yearMonths(year, today).map((cell) => entriesBetween(entries, cell.from, cell.to).filter((row) => row.entry.doses.some((dose) => dose.name === name)).length);
}

/** The most recent `count` years with any entry, oldest first, for one-line-per-year comparisons. */
export const comparisonYears = (entries: Map<string, HealthDay>, count = 6) => entryYears(entries).slice(0, count).reverse();

export const formatMinutes = (value: number) => `${Math.floor(value / 60)}h ${String(Math.round(value % 60)).padStart(2, "0")}m`;
export function parseSleepText(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const clock = /^(\d{1,2})[:.](\d{2})$/.exec(trimmed);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  const hours = /^(\d{1,2})\s*h(?:\s*(\d{1,2})\s*m?)?$/i.exec(trimmed);
  if (hours) return Number(hours[1]) * 60 + Number(hours[2] ?? 0);
  return /^\d{2,4}$/.test(trimmed) ? Number(trimmed) : NaN;
}
export const percent = (value: number) => value * 100 >= 10 || value === 0 ? `${Math.round(value * 100)}%` : `${(value * 100).toFixed(1)}%`;
