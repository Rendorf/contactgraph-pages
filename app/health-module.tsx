"use client";

import { Component, useCallback, useEffect, useMemo, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ChartColumn, Check, ChevronDown, ChevronRight, ChevronUp, Flame, HeartPulse, ListChecks, Lock, Pencil, Plus, Repeat2, Sparkles, Table2, Thermometer, Trash2, TriangleAlert, UserPlus, X } from "lucide-react";
import { toast } from "sonner";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useAuth } from "./auth-context";
import {
  FEVER, HEALTH_MAX_PROFILES, addDays, defaultProfile, entriesBetween, entriesFor, entryYears, episodes, firstLogged, formatCount, formatMinutes, habitCounter, habitShare, habitStreak,
  isUnwell, isYearPeriod, maxTemp, medicineNames, monthlyCounts, monthlyDoseDays, monthlyTable, ongoingEpisode, parseSleepText, percent, periodBuckets, periodRange, readHealthDay, shortDate, sleepAfter, slugForHabit, targetStatus,
  comparisonYears, validHealthDate, validateDay, weightedIndex, yearlyScores, yearlyShares,
  type HealthDay, type HealthDose, type HealthGroup, type HealthHabit, type HealthKind, type HealthPeriod, type HealthProfile, type HealthTemp, type HealthView,
} from "./health-model";

/* Private health log (B-104). Phone-first: one column below 760px of module width, two or three columns above. */

type Contact = { id: string; name: string };
type Table = { head: string[]; rows: string[][]; foot?: string[][] };
type SleepDraft = { total: string; deep: string; rem: string; score: string };
type Draft = { score: number | null; supplements: string[]; habits: string[]; symptoms: string[]; note: string; sleep: SleepDraft; temps: HealthTemp[]; doses: HealthDose[] };
type SaveResult = { pending?: boolean };

const PERSON_KEY = "contactgraph:health-person";
const CHANGED = "contactgraph:health-changed";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
const dayLabel = (day: string) => `${WEEKDAYS[weekday(day)]} ${shortDate(day)}`;
const longLabel = (day: string) => `${WEEKDAYS_LONG[weekday(day)]} ${shortDate(day)}`;
const pad = (value: number) => String(value).padStart(2, "0");
const nowTime = () => { const now = new Date(); return `${pad(now.getHours())}:${pad(now.getMinutes())}`; };
const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
const classes = (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" ");
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const message = (error: unknown) => error instanceof Error ? error.message : "Something went wrong.";

/** Open the Health module on one person (used by the Today card). */
export function rememberHealthPerson(profileId: string) {
  try { sessionStorage.setItem(PERSON_KEY, profileId); } catch { /* storage may be unavailable */ }
}

export function useHealth(enabled = true) {
  const [data, setData] = useState<HealthView | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    if (!enabled) return;
    const response = await fetch("/api/health", { cache: "no-store" });
    const body = await response.json().catch(() => ({})) as HealthView & { error?: string };
    if (!response.ok || !Array.isArray(body.profiles) || !Array.isArray(body.months)) throw new Error(body.error || "The health log could not be loaded.");
    setData(body); setError("");
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const initial = window.setTimeout(() => void load().catch((cause) => { if (active) setError(message(cause)); }), 0);
    const refresh = () => void load().catch(() => undefined);
    const events = ["contactgraph:collection:health_profiles", "contactgraph:collection:health_months", CHANGED, "contactgraph:outbox"];
    for (const name of events) window.addEventListener(name, refresh);
    return () => { active = false; window.clearTimeout(initial); for (const name of events) window.removeEventListener(name, refresh); };
  }, [enabled, load]);
  const mutate = useCallback(async (payload: Record<string, unknown>) => {
    const response = await fetch("/api/health", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const body = await response.json().catch(() => ({})) as SaveResult & { error?: string };
    if (!response.ok) throw new Error(body.error || "The health log could not be saved.");
    await load().catch(() => undefined);
    window.dispatchEvent(new Event(CHANGED));
    return body;
  }, [load]);
  return { data, error, loading: enabled && !data && !error, mutate, refresh: load };
}

/* ---------- Drafts ---------- */
const blankSleep = (): SleepDraft => ({ total: "", deep: "", rem: "", score: "" });
const toDraft = (day: HealthDay | null | undefined): Draft => day ? {
  score: day.score, supplements: [...day.supplements], habits: [...day.habits], symptoms: [...day.symptoms], note: day.note,
  sleep: day.sleep ? { total: formatMinutes(day.sleep.total), deep: day.sleep.deep == null ? "" : String(day.sleep.deep), rem: day.sleep.rem == null ? "" : String(day.sleep.rem), score: day.sleep.score == null ? "" : String(day.sleep.score) } : blankSleep(),
  temps: day.temps.map((item) => ({ ...item })), doses: day.doses.map((item) => ({ ...item })),
} : { score: null, supplements: [], habits: [], symptoms: [], note: "", sleep: blankSleep(), temps: [], doses: [] };

function fromDraft(draft: Draft): HealthDay {
  const total = parseSleepText(draft.sleep.total);
  if (Number.isNaN(total)) throw new Error("Enter total sleep like 6h 05m or 6:05.");
  const whole = (value: string, label: string) => {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const number = Number(trimmed);
    if (!Number.isInteger(number)) throw new Error(`${label} must be a whole number.`);
    return number;
  };
  const deep = whole(draft.sleep.deep, "Deep sleep"), rem = whole(draft.sleep.rem, "REM sleep"), score = whole(draft.sleep.score, "Sleep score");
  if (total == null && (deep != null || rem != null || score != null)) throw new Error("Enter total sleep, or clear the other sleep fields.");
  return validateDay({ score: draft.score, supplements: draft.supplements, habits: draft.habits, symptoms: draft.symptoms, note: draft.note,
    sleep: total == null ? null : { total, deep, rem, score }, temps: draft.temps, doses: draft.doses });
}
const toggle = (list: string[], value: string) => list.includes(value) ? list.filter((item) => item !== value) : [...list, value];

/* ---------- Tooltip (pointer, touch and keyboard) ---------- */
function useTooltip() {
  const tip = useRef<HTMLDivElement>(null);
  const hide = useCallback(() => { if (tip.current) tip.current.hidden = true; }, []);
  const show = useCallback((target: EventTarget | null, x: number, y: number) => {
    const element = tip.current;
    const source = target instanceof Element ? target.closest<HTMLElement>("[data-tip-v]") : null;
    if (!element) return;
    if (!source) { element.hidden = true; return; }
    element.querySelector("strong")!.textContent = source.dataset.tipV ?? "";
    element.querySelector("span")!.textContent = source.dataset.tipL ?? "";
    element.hidden = false;
    let left = x + 12, top = y - element.offsetHeight - 12;
    left = Math.min(left, window.innerWidth - element.offsetWidth - 8);
    if (top < 8) top = y + 18;
    element.style.left = `${Math.max(8, left)}px`;
    element.style.top = `${top}px`;
  }, []);
  useEffect(() => {
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [hide]);
  const handlers = {
    onPointerMove: (event: PointerEvent) => show(event.target, event.clientX, event.clientY),
    onPointerDown: (event: PointerEvent) => show(event.target, event.clientX, event.clientY),
    onPointerLeave: hide,
    onFocus: (event: FocusEvent) => {
      const source = event.target instanceof Element ? event.target.closest("[data-tip-v]") : null;
      if (source) { const rect = source.getBoundingClientRect(); show(source, rect.left + rect.width / 2, rect.top); }
    },
    onBlur: hide,
  };
  const layer = <div ref={tip} className="hl-tooltip" hidden aria-hidden="true"><strong /><span /></div>;
  return { handlers, layer };
}
const tipProps = (value: string, label: string, focusable = false) => ({
  "data-tip-v": value, "data-tip-l": label, ...(focusable ? { tabIndex: 0, "aria-label": `${label}: ${value}` } : {}),
});

/* ---------- Charts: one hue, 4px rounded data ends, 2px lines, 10% area wash ---------- */
function barPath(x: number, y: number, width: number, height: number, radius = 4) {
  if (height <= 0.5) return "";
  const r = Math.min(radius, height, width / 2);
  return `M${x},${y + height}V${y + r}Q${x},${y} ${x + r},${y}H${x + width - r}Q${x + width},${y} ${x + width},${y + r}V${y + height}Z`;
}

function Columns({ values, labels, longs, width = 160, height = 78, format = (value: number) => String(value), unit = "", max, reference }: {
  values: Array<number | null>; labels: string[]; longs: string[]; width?: number; height?: number;
  format?: (value: number) => string; unit?: string; max?: number; reference?: { value: number; label: string };
}) {
  const real = values.filter((value): value is number => value != null);
  if (!real.some(Boolean)) return <p className="hl-hint">None in this period.</p>;
  const top = 12, bottom = 14, count = values.length, band = width / count, barWidth = Math.min(24, band * 0.64);
  const highest = max ?? Math.max(1, ...real, reference?.value ?? 0);
  const inner = height - top - bottom;
  const peak = values.indexOf(Math.max(...real));
  return <svg className="hl-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Column chart, ${labels[0]} to ${labels[count - 1]}. Use the table for values.`}>
    {reference && <><line className="ref" x1={0} x2={width} y1={top + inner - (reference.value / highest) * inner} y2={top + inner - (reference.value / highest) * inner} />
      <text x={width} y={top + inner - (reference.value / highest) * inner - 3} textAnchor="end">{reference.label}</text></>}
    {values.map((value, index) => {
      const x = index * band + (band - barWidth) / 2, barHeight = value == null ? 0 : (value / highest) * inner, y = top + inner - barHeight;
      return <g key={index} className="colband" {...tipProps(value == null ? "No data" : `${format(value)}${unit}`, longs[index], true)}>
        <rect className="hit" x={index * band} y={0} width={band} height={height} />
        {barHeight > 0 && <path className="bar" d={barPath(x, y, barWidth, barHeight)} />}
        {index === peak && value ? <text className="val" x={x + barWidth / 2} y={y - 3} textAnchor="middle">{format(value)}</text> : null}
      </g>;
    })}
    <line className="base" x1={0} x2={width} y1={top + inner} y2={top + inner} />
    <text x={1} y={height - 2}>{labels[0]}</text><text x={width - 1} y={height - 2} textAnchor="end">{labels[count - 1]}</text>
  </svg>;
}

function LineChart({ values, labels, longs, width = 320, height = 110, format = (value: number) => String(value), reference, zero = false, padRight = 26 }: {
  values: Array<number | null>; labels: string[]; longs: string[]; width?: number; height?: number;
  format?: (value: number) => string; reference?: { value: number; label: string }; zero?: boolean; padRight?: number;
}) {
  const top = 12, bottom = 14, left = 2, count = values.length;
  const real = values.filter((value): value is number => value != null);
  if (!real.length) return <p className="hl-hint">No data for this period.</p>;
  let low = Math.min(...real, reference?.value ?? Infinity), high = Math.max(...real, reference?.value ?? -Infinity);
  if (zero) { low = Math.min(0, low); high = Math.max(0, high); }
  if (high === low) high = low + 1;
  const padding = (high - low) * 0.12; low = zero ? low : low - padding; high += padding;
  const inner = height - top - bottom;
  const xs = (index: number) => left + (count === 1 ? 0 : (index * (width - left - padRight)) / (count - 1));
  const ys = (value: number) => top + inner - ((value - low) / (high - low)) * inner;
  let line = "", area = "", segment: Array<[number, number]> = [];
  const flush = () => {
    if (segment.length) {
      line += segment.map(([x, y], index) => `${index ? "L" : "M"}${x},${y}`).join("");
      if (segment.length > 1) area += `M${segment[0][0]},${top + inner}${segment.map(([x, y]) => `L${x},${y}`).join("")}L${segment[segment.length - 1][0]},${top + inner}Z`;
    }
    segment = [];
  };
  values.forEach((value, index) => value == null ? flush() : segment.push([xs(index), ys(value)]));
  flush();
  const bandWidth = count === 1 ? width : (width - left - padRight) / (count - 1);
  const last = values.reduce<number>((found, value, index) => value == null ? found : index, -1);
  return <svg className="hl-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Line chart, ${labels[0]} to ${labels[count - 1]}. Use the table for values.`}>
    {zero && low < 0 && <line className="grid" x1={0} x2={width - padRight} y1={ys(0)} y2={ys(0)} />}
    {reference && <><line className="ref" x1={0} x2={width - padRight} y1={ys(reference.value)} y2={ys(reference.value)} /><text x={width - padRight + 3} y={ys(reference.value) + 3}>{reference.label}</text></>}
    <path className="area" d={area} /><path className="line" d={line} />
    {values.map((value, index) => value == null ? null : <g key={index} className="band" {...tipProps(format(value), longs[index], true)}>
      <rect className="hit" x={xs(index) - bandWidth / 2} y={0} width={bandWidth} height={height} />
      <line className="xh" x1={xs(index)} x2={xs(index)} y1={top} y2={top + inner} /><circle className="dot xd" cx={xs(index)} cy={ys(value)} r={4} />
    </g>)}
    {last >= 0 && <><circle className="dot" cx={xs(last)} cy={ys(values[last]!)} r={4} /><text className="val" x={xs(last) + 7} y={ys(values[last]!) + 3}>{format(values[last]!)}</text></>}
    <line className="base" x1={0} x2={width - padRight} y1={top + inner} y2={top + inner} />
    <text x={1} y={height - 2}>{labels[0]}</text><text x={width - padRight} y={height - 2} textAnchor="end">{labels[count - 1]}</text>
  </svg>;
}

function DataTable({ head, rows, foot }: Table) {
  const cells = (row: string[]) => row.map((cell, column) => column ? <td key={column}>{cell}</td> : <th scope="row" key={column}>{cell}</th>);
  return <table className="hl-table"><thead><tr>{head.map((cell) => <th scope="col" key={cell}>{cell}</th>)}</tr></thead>
    <tbody>{rows.map((row, index) => <tr key={index}>{cells(row)}</tr>)}</tbody>
    {foot && foot.length > 0 && <tfoot>{foot.map((row, index) => <tr key={index}>{cells(row)}</tr>)}</tfoot>}</table>;
}

/* ---------- Several series on one chart (B-118): the spreadsheet's line charts ---------- */
type Series = { label: string; values: Array<number | null> };
const seriesClass = (index: number) => `s${(index % 6) + 1}`;

function MultiLine({ series, labels, longs, width = 320, height = 130, format = (value: number) => String(value), unit = "", padRight = 48 }: {
  series: Series[]; labels: string[]; longs: string[]; width?: number; height?: number; format?: (value: number) => string; unit?: string; padRight?: number;
}) {
  const top = 12, bottom = 14, left = 2, count = labels.length;
  const real = series.flatMap((item) => item.values.filter((value): value is number => value != null));
  if (!real.length || count === 0) return <p className="hl-hint">No data for this period.</p>;
  const low = Math.min(0, ...real);
  let high = Math.max(...real);
  if (high === low) high = low + 1;
  high += (high - low) * 0.12;
  const inner = height - top - bottom;
  const xs = (index: number) => left + (count === 1 ? 0 : (index * (width - left - padRight)) / (count - 1));
  const ys = (value: number) => top + inner - ((value - low) / (high - low)) * inner;
  const path = (values: Array<number | null>) => {
    let line = "", segment: string[] = [];
    const flush = () => { line += segment.map((point, index) => `${index ? "L" : "M"}${point}`).join(""); segment = []; };
    values.forEach((value, index) => value == null ? flush() : segment.push(`${xs(index)},${ys(value)}`));
    flush();
    return line;
  };
  const bandWidth = count === 1 ? width : (width - left - padRight) / (count - 1);
  // Direct labels at each line's end, nudged apart so up to six names stay readable; the legend repeats them.
  const ends = series.map((item, index) => {
    const last = item.values.reduce<number>((found, value, at) => value == null ? found : at, -1);
    return last < 0 ? null : { index, x: xs(last), y: ys(item.values[last]!), label: item.label };
  }).filter((item): item is { index: number; x: number; y: number; label: string } => item !== null).sort((a, b) => a.y - b.y);
  for (let at = 1; at < ends.length; at++) if (ends[at].y - ends[at - 1].y < 9) ends[at].y = ends[at - 1].y + 9;
  return <svg className="hl-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Line chart with ${series.length} lines, ${labels[0]} to ${labels[count - 1]}. Use the table for values.`}>
    {low < 0 && <line className="grid" x1={0} x2={width - padRight} y1={ys(0)} y2={ys(0)} />}
    {series.map((item, index) => <path key={index} className={`line ${seriesClass(index)}`} d={path(item.values)} />)}
    {labels.map((_, at) => <g key={at} className="band" {...tipProps(series.map((item) => `${item.label} ${item.values[at] == null ? "–" : `${format(item.values[at]!)}${unit}`}`).join(" · "), longs[at], true)}>
      <rect className="hit" x={xs(at) - bandWidth / 2} y={0} width={bandWidth} height={height} />
      <line className="xh" x1={xs(at)} x2={xs(at)} y1={top} y2={top + inner} />
      {series.map((item, index) => item.values[at] == null ? null : <circle key={index} className={`dot xd ${seriesClass(index)}`} cx={xs(at)} cy={ys(item.values[at]!)} r={3.5} />)}
    </g>)}
    {ends.map((end) => <text key={end.index} className="end" x={end.x + 7} y={end.y + 3}>{end.label.length > 9 ? `${end.label.slice(0, 8)}…` : end.label}</text>)}
    <line className="base" x1={0} x2={width - padRight} y1={top + inner} y2={top + inner} />
    <text x={1} y={height - 2}>{labels[0]}</text><text x={width - padRight} y={height - 2} textAnchor="end">{labels[count - 1]}</text>
  </svg>;
}

function Legend({ items }: { items: string[] }) {
  return <ul className="hl-legend" aria-label="Lines">{items.map((label, index) => <li key={`${index}-${label}`}><span className={`hl-swatch ${seriesClass(index)}`} aria-hidden="true" />{label}</li>)}</ul>;
}

/** One line per year over the twelve months, for one habit or medicine chosen from chips (the spreadsheet's "Year comparison" chart). */
function YearComparisonCard({ title, sub, options, initial, years, series, format = formatCount, unit = " days" }: {
  title: string; sub: string; options: Array<[string, string]>; initial?: string; years: number[]; series: (id: string, year: number) => number[]; format?: (value: number) => string; unit?: string;
}) {
  const [pick, setPick] = useState(initial ?? options[0]?.[0] ?? "");
  const active = options.some(([value]) => value === pick) ? pick : options[0]?.[0] ?? "";
  const lines: Series[] = years.map((year) => { const values = series(active, year); return { label: String(year), values: [...values, ...Array<null>(12 - values.length).fill(null)] }; });
  const name = options.find(([value]) => value === active)?.[1] ?? "";
  return <Card title={title} sub={sub} wide table={{ head: ["Month", ...years.map(String)], rows: MONTHS.map((month, index) => [month, ...lines.map((line) => line.values[index] == null ? "–" : format(line.values[index]!))]) }}>
    {options.length > 1 && <ColorByFilter options={options} value={active} onChange={setPick} />}
    <MultiLine series={lines} labels={MONTHS} longs={MONTHS.map((month) => `${month}, ${name}`)} format={format} unit={unit} />
    <Legend items={lines.map((line) => line.label)} />
  </Card>;
}

class ChartBoundary extends Component<{ table?: Table | null; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.table ? <div className="hl-table-wrap"><p className="hl-hint" role="status">Chart unavailable. Showing the values as a table.</p><DataTable {...this.props.table} /></div>
      : <p className="hl-hint" role="status">This section could not be displayed.</p>;
  }
}

function Card({ title, sub, table, wide, full, action, className, children, id }: {
  title: ReactNode; sub?: ReactNode; table?: Table | null; wide?: boolean; full?: boolean; action?: ReactNode; className?: string; children: ReactNode; id?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  return <section className={classes("hl-card", wide && "hl-wide", full && "hl-full", className)} id={id}>
    <div className="hl-card-head"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div>
      {table ? <button type="button" className="hl-link" aria-pressed={showTable} onClick={() => setShowTable((value) => !value)}>{showTable ? <ChartColumn /> : <Table2 />}<span>{showTable ? "Chart" : "Table"}</span></button> : action}</div>
    {showTable && table ? <div className="hl-table-wrap"><DataTable {...table} /></div> : <ChartBoundary table={table}>{children}</ChartBoundary>}
  </section>;
}

function Chip({ label, pressed, onClick, tone, hint }: { label: string; pressed: boolean; onClick: () => void; tone?: "limit" | "symptom"; hint?: string }) {
  return <button type="button" className={classes("hl-chip", tone && `hl-${tone}`)} aria-pressed={pressed} onClick={onClick}>{pressed && <Check />}{label}{hint && <small>{hint}</small>}</button>;
}

/* ---------- Heatmap ---------- */
type ColorBy = string;
const scoreRamp = (score: number | null) => {
  const share = score == null ? 8 : score >= 10 ? 100 : score >= 9 ? 82 : score >= 8 ? 58 : score >= 7 ? 38 : score >= 6 ? 24 : 14;
  return `color-mix(in oklab, var(--brand) ${share}%, var(--card))`;
};
const unwellRamp = (score: number | null) => `color-mix(in oklab, var(--status-urgent) ${score == null ? 45 : score <= 5 ? 100 : score <= 6 ? 70 : score <= 7 ? 45 : 25}%, var(--card))`;
const HATCH = "repeating-linear-gradient(135deg, var(--border) 0 1.5px, transparent 1.5px 4px)";

const noteLine = (note: string) => { const line = note.split("\n")[0].trim(); return line.length > 70 ? `${line.slice(0, 69)}…` : line; };

function Heatmap({ entries, from, to, today, kind, colorBy, habitLabel, showPrivate, privateIds, colorLabel, has }: {
  entries: Map<string, HealthDay>; from: string; to: string; today: string; kind: HealthKind; colorBy: ColorBy;
  habitLabel: (id: string) => string; showPrivate: boolean; privateIds: Set<string>; colorLabel: string; has?: (entry: HealthDay, habitId: string) => boolean;
}) {
  const months: string[] = [];
  for (let month = from.slice(0, 7); month <= to.slice(0, 7);) {
    months.push(month);
    const [year, number] = month.split("-").map(Number);
    month = number === 12 ? `${year + 1}-01` : `${year}-${pad(number + 1)}`;
  }
  const self = kind === "self";
  const marked = (entry: HealthDay) => colorBy === "fever" ? maxTemp(entry) >= FEVER : colorBy === "medicine" ? entry.doses.length > 0
    : colorBy.startsWith("habit:") ? (has ? has(entry, colorBy.slice(6)) : entry.habits.includes(colorBy.slice(6))) : false;
  return <>
    <div className="hl-heat" role="img" aria-label={`Calendar of days coloured by ${colorLabel}. Use the table for exact values.`}>
      {months.map((month) => <div className="hl-heat-row" key={month}>
        <span className="m">{MONTHS[Number(month.slice(5, 7)) - 1]}</span>
        {Array.from({ length: 31 }, (_, index) => {
          const date = `${month}-${pad(index + 1)}`;
          if (new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date || date > to || date < from) return <span key={index} className="c none" />;
          const entry = entries.get(date), isToday = date === today ? " today" : "";
          if (!entry) return self ? <span key={index} className={`c missing${isToday}`} {...tipProps("Not logged", longLabel(date))} />
            : <span key={index} className={`c${isToday}`} {...tipProps("Well", `${longLabel(date)} · no entry`)} />;
          const detail = [...entry.habits.filter((id) => showPrivate || !privateIds.has(id)).map(habitLabel), ...entry.symptoms, ...(entry.note ? [noteLine(entry.note)] : [])].join(", ");
          const unwell = isUnwell(entry, kind);
          let background: string, value: string;
          if (colorBy === "score") { background = scoreRamp(entry.score); value = `Wellbeing ${entry.score ?? "–"} / 10`; }
          else if (colorBy === "unwell") { background = unwell ? unwellRamp(Math.min(entry.score ?? 7, 7)) : "var(--surface-subtle)"; value = unwell ? "Unwell" : "Well"; }
          else { background = marked(entry) ? "var(--brand)" : "var(--surface-subtle)"; value = marked(entry) ? "Yes" : "No"; }
          return <span key={index} className={`c${isToday}`} style={{ background }} {...tipProps(value, `${longLabel(date)}${detail ? ` · ${detail}` : ""}`)} />;
        })}
      </div>)}
    </div>
    <div className="hl-heat-legend">
      {colorBy === "score" ? <><span className="ramp">{[6, 7, 8, 9, 10].map((score) => <i key={score} style={{ background: scoreRamp(score) }} />)}</span> Wellbeing 6 → 10</>
        : colorBy === "unwell" ? <><span className="ramp">{[7, 6, 5].map((score) => <i key={score} style={{ background: unwellRamp(score) }} />)}</span> Mildly → very unwell <span><i style={{ background: "var(--surface-subtle)" }} />Well</span></>
          : <><span><i style={{ background: "var(--brand)" }} />{colorLabel}</span><span><i style={{ background: "var(--surface-subtle)" }} />No</span></>}
      {self ? <span><i style={{ background: HATCH }} />Not logged</span> : <span>No entry counts as well</span>}
    </div>
  </>;
}

/* ---------- Main module ---------- */
type DashboardBoundaryProps = {
  profile: HealthProfile; entries: Map<string, HealthDay>; today: string; period: HealthPeriod; years: number[];
  onPeriod: (period: HealthPeriod) => void; onLog: () => void; canManage: boolean; showPrivate: boolean; children: ReactNode;
};

/** A failed chart must not take the Health module or the rest of ContactGraph down. */
class DashboardBoundary extends Component<DashboardBoundaryProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <DashboardSummary {...this.props} />;
    return this.props.children;
  }
}

export function HealthModule({ contacts }: { contacts: Contact[] }) {
  const { can } = useAuth();
  const canManage = can("health.manage");
  const { data, error, loading, mutate, refresh } = useHealth(can("health.view"));
  const [tab, setTab] = useState<"log" | "dash">(canManage ? "log" : "dash");
  const [personId, setPersonId] = useState(() => { try { const value = sessionStorage.getItem(PERSON_KEY); sessionStorage.removeItem(PERSON_KEY); return value || "self"; } catch { return "self"; } });
  const [selectedDay, setSelectedDay] = useState("");
  const [drafts, setDrafts] = useState<Record<string, { draft: Draft; base: HealthDay | null }>>({});
  const [period, setPeriod] = useState<HealthPeriod>("30");
  const [colorBy, setColorBy] = useState<ColorBy>("");
  const [showPrivate, setShowPrivate] = useState(false);
  const [privateOpen, setPrivateOpen] = useState(false);
  const [extraOpen, setExtraOpen] = useState<Record<string, boolean>>({});
  const [scoreError, setScoreError] = useState(false);
  const [sheet, setSheet] = useState<"" | "add-person" | "lists">("");
  const [saving, setSaving] = useState(false);
  const { handlers, layer } = useTooltip();

  const profiles = useMemo(() => data?.profiles ?? [], [data]);
  const profile = profiles.find((item) => item.id === personId) ?? profiles[0] ?? null;
  const today = data?.today ?? "";
  const day = selectedDay && selectedDay <= today ? selectedDay : today;
  const entries = useMemo(() => profile && data ? entriesFor(data, profile.id) : new Map<string, HealthDay>(), [data, profile]);
  const pastYears = useMemo(() => entryYears(entries).filter((year) => year < Number(today.slice(0, 4))), [entries, today]);
  const saved = entries.get(day) ?? null;
  const draftKey = profile ? `${profile.id}|${day}` : "";
  const draftEntry = drafts[draftKey];
  const draft = draftEntry?.draft ?? toDraft(saved);
  const dirty = Boolean(draftEntry);

  const edit = (change: (draft: Draft) => Draft) => {
    if (!profile) return;
    setScoreError(false);
    setDrafts((current) => {
      const existing = current[draftKey];
      return { ...current, [draftKey]: { draft: change(existing ? existing.draft : toDraft(saved)), base: existing ? existing.base : saved } };
    });
  };
  const discard = (key: string) => setDrafts((current) => { const next = { ...current }; delete next[key]; return next; });
  const choosePerson = (id: string) => { setPersonId(id); setSelectedDay(""); setScoreError(false); setColorBy(""); };

  const saveDay = async (profileId: string, date: string, entry: HealthDay | null, expected: HealthDay | null) =>
    mutate({ type: "save-day", profile_id: profileId, date, entry, expected });

  const save = async () => {
    if (!profile || saving) return;
    if (profile.kind === "self" && draft.score === null) {
      setScoreError(true);
      document.getElementById("hl-score-card")?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    let entry: HealthDay;
    try { entry = fromDraft(draft); } catch (cause) { toast.error(message(cause)); return; }
    const expected = draftEntry ? draftEntry.base : saved, profileId = profile.id, date = day, key = draftKey;
    setSaving(true);
    try {
      const result = await saveDay(profileId, date, entry, expected);
      discard(key);
      toast.success(result.pending ? "Saved on this device. It will sync when you are back online." : `Saved ${profile.kind === "self" ? "" : `${profile.name} · `}${dayLabel(date)}`, {
        action: { label: "Undo", onClick: () => void saveDay(profileId, date, expected, entry).then(() => toast("Save undone")).catch((cause) => toast.error(message(cause))) },
      });
    } catch (cause) { toast.error(message(cause)); } finally { setSaving(false); }
  };
  const removeDay = async () => {
    if (!profile || !saved || !window.confirm(`Remove the entry for ${longLabel(day)}?`)) return;
    try { await saveDay(profile.id, day, null, saved); discard(draftKey); toast.success(`Removed ${dayLabel(day)}`); } catch (cause) { toast.error(message(cause)); }
  };
  const repeatYesterday = () => {
    if (!profile) return;
    const previous = entries.get(addDays(day, -1));
    if (!previous) { toast("Nothing logged the day before to repeat."); return; }
    edit((current) => profile.kind === "self" ? { ...current, score: previous.score, supplements: [...previous.supplements] } : { ...current, score: previous.score, symptoms: [...previous.symptoms] });
    toast(profile.kind === "self" ? `Copied score and supplements from ${dayLabel(addDays(day, -1))}` : `Copied score and symptoms from ${dayLabel(addDays(day, -1))}`);
  };

  if (!can("health.view")) return null;
  const header = <header className="hl-header">
    <div className="hl-title"><span className="hl-mini-icon"><HeartPulse /></span><div><h1 className="module-title">Health</h1>
      <p className="hl-privacy"><Lock />Private · never on contact pages or in exports</p></div></div>
    {canManage && <div className="hl-tabs" role="tablist" aria-label="Health views">
      <button type="button" role="tab" aria-selected={tab === "log"} onClick={() => setTab("log")}><Pencil />Log</button>
      <button type="button" role="tab" aria-selected={tab === "dash"} onClick={() => setTab("dash")}><ChartColumn />Dashboard</button>
    </div>}
    {profiles.length > 0 && <div className="hl-people" role="radiogroup" aria-label="Person">
      {profiles.map((item) => {
        const unwell = item.kind === "family" && data && isUnwell(entriesFor(data, item.id).get(addDays(today, -1)), "family");
        return <button type="button" role="radio" key={item.id} className="hl-person" aria-checked={item.id === profile?.id} onClick={() => choosePerson(item.id)}>
          <span className="hl-avatar" aria-hidden="true">{initials(item.name)}</span>{item.kind === "self" ? "You" : item.name}
          {unwell && <span className="hl-sick"><Thermometer />Unwell</span>}</button>;
      })}
      {canManage && profiles.length < HEALTH_MAX_PROFILES && <button type="button" className="hl-person hl-add" onClick={() => setSheet("add-person")}><UserPlus />Add person</button>}
    </div>}
  </header>;

  let body: ReactNode;
  if (loading) body = <div className="hl-card hl-empty" role="status">Loading your health log…</div>;
  else if (error || !data) body = <div className="hl-card hl-empty" role="alert"><h3>Health log unavailable</h3><p>{error}</p><button type="button" className="hl-btn secondary" onClick={() => void refresh().catch((cause) => toast.error(message(cause)))}>Try again</button></div>;
  else if (!profiles.some((item) => item.kind === "self") && (tab === "log" || !profiles.length)) body = <SetupCard canManage={canManage} mutate={mutate} onCreated={() => choosePerson("self")} />;
  else if (!profile) body = null;
  else if (tab === "log" && canManage) body = <LogView profile={profile} entries={entries} today={today} day={day} draft={draft} dirty={dirty} saved={saved}
    scoreError={scoreError} privateOpen={privateOpen} extraOpen={extraOpen} saving={saving}
    onDay={(value) => { setSelectedDay(value); setScoreError(false); }} onEdit={edit} onSave={() => void save()} onRemove={() => void removeDay()} onRepeat={repeatYesterday}
    onDiscard={() => discard(draftKey)} onPrivate={() => setPrivateOpen((value) => !value)} onExtra={(name, open) => setExtraOpen((current) => ({ ...current, [name]: open }))}
    onLists={() => setSheet("lists")} />;
  else body = <DashboardBoundary key={`${profile.id}|${period}|${showPrivate}`} profile={profile} entries={entries} today={today} period={period} years={pastYears} onPeriod={setPeriod} onLog={() => setTab("log")} canManage={canManage} showPrivate={showPrivate}>
    {profile.kind === "self"
      ? <SelfDashboard profile={profile} entries={entries} today={today} period={period} years={pastYears} onPeriod={setPeriod} colorBy={colorBy || "score"} onColorBy={setColorBy} showPrivate={showPrivate} onPrivate={() => setShowPrivate((value) => !value)} onLog={() => setTab("log")} canManage={canManage} />
      : <FamilyDashboard profile={profile} entries={entries} today={today} period={period} years={pastYears} onPeriod={setPeriod} colorBy={colorBy || "unwell"} onColorBy={setColorBy} />}
  </DashboardBoundary>;

  return <section className="health-module" {...handlers}>
    {header}
    {body}
    {layer}
    {sheet === "add-person" && <AddPersonSheet contacts={contacts} profiles={profiles} mutate={mutate} onClose={() => setSheet("")} onAdded={choosePerson} />}
    {sheet === "lists" && profile && <ListsSheet profile={profile} mutate={mutate} onClose={() => setSheet("")} onDeleted={() => choosePerson("self")} />}
  </section>;
}

function SetupCard({ canManage, mutate, onCreated }: { canManage: boolean; mutate: (payload: Record<string, unknown>) => Promise<SaveResult>; onCreated: () => void }) {
  const { user } = useAuth();
  const [name, setName] = useState(user?.display_name?.trim() || "Me");
  const [busy, setBusy] = useState(false);
  if (!canManage) return <div className="hl-card hl-empty"><span className="hl-mini-icon"><HeartPulse /></span><h3>No health log yet</h3><p>The owner has not started a health log.</p></div>;
  const start = async () => {
    setBusy(true);
    try { await mutate({ type: "create-profile", profile: defaultProfile("self", name.trim() || "Me") }); onCreated(); toast.success("Health log started"); }
    catch (cause) { toast.error(message(cause)); } finally { setBusy(false); }
  };
  return <div className="hl-card hl-empty">
    <span className="hl-mini-icon"><HeartPulse /></span>
    <h3>Start your health log</h3>
    <p>Log how you feel each day in a few taps, and see the trends on the dashboard. The log is private: it never appears on contact pages, in exports, or to other roles.</p>
    <label className="hl-field hl-setup-name"><span>Your name</span><input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
    <p className="hl-hint">You start with common habits, supplements and symptoms. Edit them any time with <b>Edit lists</b>.</p>
    <button type="button" className="hl-btn primary" disabled={busy || !name.trim()} onClick={() => void start()}><Check />{busy ? "Starting…" : "Start health log"}</button>
  </div>;
}

/* ---------- Log ---------- */
function LogView({ profile, entries, today, day, draft, dirty, saved, scoreError, privateOpen, extraOpen, saving, onDay, onEdit, onSave, onRemove, onRepeat, onDiscard, onPrivate, onExtra, onLists }: {
  profile: HealthProfile; entries: Map<string, HealthDay>; today: string; day: string; draft: Draft; dirty: boolean; saved: HealthDay | null;
  scoreError: boolean; privateOpen: boolean; extraOpen: Record<string, boolean>; saving: boolean;
  onDay: (day: string) => void; onEdit: (change: (draft: Draft) => Draft) => void; onSave: () => void; onRemove: () => void; onRepeat: () => void; onDiscard: () => void;
  onPrivate: () => void; onExtra: (name: string, open: boolean) => void; onLists: () => void;
}) {
  const self = profile.kind === "self";
  const yesterday = entries.get(addDays(day, -1));
  const missing = self && entries.size ? Array.from({ length: 6 }, (_, index) => addDays(today, index - 6)).find((date) => !entries.has(date)) : undefined;
  const episode = !self ? ongoingEpisode(entries, day, "family") : null;
  let banner: ReactNode = null;
  if (saved && !dirty && day !== today) banner = <div className="hl-banner"><Pencil /><div><strong>Editing {longLabel(day)}</strong>Changes replace what you saved for this day.</div></div>;
  else if (episode && !dirty && !saved) banner = <div className="hl-banner urgent"><Thermometer /><div><strong>{episode.name} since {dayLabel(episode.start)} · day {episode.day}</strong>{profile.name} was unwell the day before. How is {day === today ? "today" : "this day"}?
    <div className="hl-banner-actions">
      <button type="button" className="hl-btn small secondary" onClick={() => onEdit((current) => ({ ...current, score: yesterday?.score ?? current.score, symptoms: [...(yesterday?.symptoms ?? [])] }))}>Still unwell</button>
      <button type="button" className="hl-btn small secondary" onClick={() => onEdit((current) => ({ ...current, score: 9, symptoms: [], note: current.note || "Recovered" }))}>Recovered</button>
    </div></div></div>;
  else if (missing && missing !== day) banner = <div className="hl-banner attention"><TriangleAlert /><div><strong>{longLabel(missing)} has no entry</strong>Fill it in while you remember it.
    <div className="hl-banner-actions"><button type="button" className="hl-btn small secondary" onClick={() => onDay(missing)}>Log {dayLabel(missing)}</button></div></div></div>;

  const status = dirty ? (saved ? "Changed · not saved yet" : "Not saved yet") : saved ? "Saved" : "Nothing entered yet";
  const habitsBy = (group: HealthGroup) => profile.habits.filter((habit) => habit.group === group);
  const supplements = [...new Set([...profile.supplements, ...draft.supplements])];
  const symptoms = [...new Set([...profile.symptoms, ...draft.symptoms])];
  const sleepOpen = extraOpen.sleep ?? Boolean(draft.sleep.total);
  const tempOpen = extraOpen.temp ?? draft.temps.length > 0;
  const privateSelected = draft.habits.some((id) => habitsBy("private").some((habit) => habit.id === id));

  const scoreCard = <section className={classes("hl-card", scoreError && "hl-has-error")} id="hl-score-card">
    <div className="hl-card-head"><div><h3>{self ? "How do you feel?" : `How is ${profile.name}?`}</h3><p>{yesterday?.score ? `Day before: ${yesterday.score}. The dot marks it.` : self ? "How you felt overall." : "Optional when you log symptoms or medicine."}</p></div></div>
    <div className="hl-score-grid" role="radiogroup" aria-label="Wellbeing from 1 to 10" aria-describedby={scoreError ? "hl-score-error" : undefined}>
      {Array.from({ length: 10 }, (_, index) => index + 1).map((value) => <button type="button" role="radio" key={value} aria-checked={draft.score === value}
        aria-label={`${value}${yesterday?.score === value ? ", same as the day before" : ""}`} onClick={() => onEdit((current) => ({ ...current, score: current.score === value && !self ? null : value }))}>
        {value}{yesterday?.score === value && <span className="hl-yday" aria-hidden="true" />}</button>)}
    </div>
    <div className="hl-scale"><span>1 · very unwell</span><span>10 · perfect</span></div>
    {scoreError && <p className="hl-error" id="hl-score-error"><TriangleAlert />Choose a number from 1 to 10 to save this day.</p>}
  </section>;

  const temperatureCard = <TemperatureEditor draft={draft} onEdit={onEdit} />;
  const note = <section className="hl-card"><label className="hl-field"><span>Note</span>
    <textarea value={draft.note} maxLength={2000} placeholder={self ? "Anything worth remembering, for example “tired after the mountains”" : "For example “coughing at night”, “doctor visit”"}
      onChange={(event) => { const value = event.target.value; onEdit((current) => ({ ...current, note: value })); }} /></label></section>;

  return <>
    {banner}
    <div className="hl-date-row">
      <div><h2>{longLabel(day)}</h2><p>{day === today ? "Today" : "Earlier day"}{!self && " · log the days when unwell"}</p></div>
      <div className="hl-date-actions">
        <label className="hl-date-pick"><span className="sr-only">Pick another day</span><input type="date" min="1990-01-01" max={today} value={day} onChange={(event) => event.target.value && onDay(event.target.value)} /></label>
        <button type="button" className="hl-btn small secondary" onClick={onRepeat}><Repeat2 />Repeat day before</button>
      </div>
    </div>
    <div className="hl-week" role="group" aria-label="Last 7 days">
      {Array.from({ length: 7 }, (_, index) => addDays(today, index - 6)).map((date) => {
        const entry = entries.get(date), unwell = isUnwell(entry, profile.kind);
        const label = entry ? (unwell ? "unwell" : "logged") : self ? "not logged" : "no entry, counts as well";
        return <button type="button" key={date} className={date === day ? "selected" : ""} aria-pressed={date === day} aria-label={`${longLabel(date)}, ${label}`} onClick={() => onDay(date)}>
          <small>{date === today ? "Today" : WEEKDAYS[weekday(date)]}</small><b>{Number(date.slice(8))}</b><span className={classes("dot", entry && (unwell ? "sick" : "logged"))} /></button>;
      })}
    </div>
    <div className="hl-log-columns">
      <div>
        {scoreCard}
        {self ? <>
          <Card title="Supplements and medicine" action={<button type="button" className="hl-link" onClick={onLists}><ListChecks /><span>Edit lists</span></button>}>
            <div className="hl-chips">{supplements.map((item) => <Chip key={item} label={item} pressed={draft.supplements.includes(item)} onClick={() => onEdit((current) => ({ ...current, supplements: toggle(current.supplements, item) }))} />)}</div>
            {!supplements.length && <p className="hl-hint">Add your supplements with Edit lists.</p>}
          </Card>
          <Card title="Habits">
            {(["good", "limit"] as const).map((group) => habitsBy(group).length > 0 && <div className="hl-chip-group" key={group}>
              <p className="hl-group-label">{group === "good" ? "Good for you" : "Keep within limits"}</p>
              <div className="hl-chips">{habitsBy(group).map((habit) => <Chip key={habit.id} label={habit.label} tone={group === "limit" ? "limit" : undefined} pressed={draft.habits.includes(habit.id)}
                onClick={() => onEdit((current) => ({ ...current, habits: toggle(current.habits, habit.id) }))} />)}</div></div>)}
            {habitsBy("private").length > 0 && <div className="hl-chip-group">
              <button type="button" className="hl-private-toggle" aria-expanded={privateOpen} onClick={onPrivate}><span><Lock />Private habits{privateSelected ? " · selected" : ""}</span>{privateOpen ? <ChevronUp /> : <ChevronDown />}</button>
              {privateOpen && <><div className="hl-chips">{habitsBy("private").map((habit) => <Chip key={habit.id} label={habit.label} pressed={draft.habits.includes(habit.id)}
                onClick={() => onEdit((current) => ({ ...current, habits: toggle(current.habits, habit.id) }))} />)}</div><p className="hl-hint">Hidden on the dashboard unless you open them.</p></>}
            </div>}
            {!profile.habits.length && <p className="hl-hint">No habits yet. Add them with Edit lists.</p>}
          </Card>
        </> : <>
          <Card title="Symptoms" action={<button type="button" className="hl-link" onClick={onLists}><ListChecks /><span>Edit lists</span></button>}>
            <div className="hl-chips">{symptoms.map((item) => <Chip key={item} label={item} tone="symptom" pressed={draft.symptoms.includes(item)} onClick={() => onEdit((current) => ({ ...current, symptoms: toggle(current.symptoms, item) }))} />)}</div>
          </Card>
          <Card title="Temperature" sub="Add each reading you take">{temperatureCard}</Card>
        </>}
      </div>
      <div>
        {self ? <>
          <Card title="Symptoms" sub="Only if something was wrong">
            <div className="hl-chips">{symptoms.map((item) => <Chip key={item} label={item} tone="symptom" pressed={draft.symptoms.includes(item)} onClick={() => onEdit((current) => ({ ...current, symptoms: toggle(current.symptoms, item) }))} />)}</div>
          </Card>
          <section className="hl-card">
            <button type="button" className="hl-collapse" aria-expanded={sleepOpen} onClick={() => onExtra("sleep", !sleepOpen)}>
              <div><h3>Sleep</h3><p>{draft.sleep.total ? `${draft.sleep.total} · deep ${draft.sleep.deep || "–"} m · REM ${draft.sleep.rem || "–"} m` : "Last night, from your sleep tracker"}</p></div><ChevronRight className="chev" /></button>
            {sleepOpen && <div className="hl-collapse-body"><div className="hl-inline-fields">
              {([["total", "Total sleep", "6h 05m", ""], ["score", "Sleep score", "81", "%"], ["deep", "Deep sleep", "52", "min"], ["rem", "REM sleep", "84", "min"]] as const).map(([field, label, placeholder, unit]) =>
                <label className="hl-field" key={field}><span>{label}</span><span className="hl-unit"><input inputMode={field === "total" ? "text" : "numeric"} placeholder={placeholder} value={draft.sleep[field]}
                  onChange={(event) => { const value = event.target.value; onEdit((current) => ({ ...current, sleep: { ...current.sleep, [field]: value } })); }} />{unit && <em>{unit}</em>}</span></label>)}
            </div></div>}
          </section>
          <section className="hl-card">
            <button type="button" className="hl-collapse" aria-expanded={tempOpen} onClick={() => onExtra("temp", !tempOpen)}>
              <div><h3>Temperature</h3><p>{draft.temps.length ? draft.temps.map((item) => `${item.value.toFixed(1)} °C`).join(", ") : "Only when you measured it"}</p></div><ChevronRight className="chev" /></button>
            {tempOpen && <div className="hl-collapse-body">{temperatureCard}</div>}
          </section>
        </> : <Card title="Medicine given" action={<button type="button" className="hl-link" onClick={onLists}><ListChecks /><span>Edit lists</span></button>}>
          <ul className="hl-readings">{draft.doses.map((dose, index) => <li key={`${dose.time}-${dose.name}-${index}`}><span><b>{dose.name}</b> <span className="time">{dose.time || "time not recorded"}</span></span>
            <button type="button" className="hl-remove" aria-label={dose.time ? `Remove ${dose.name} at ${dose.time}` : `Remove ${dose.name}`} onClick={() => onEdit((current) => ({ ...current, doses: current.doses.filter((_, item) => item !== index) }))}><X /></button></li>)}</ul>
          <p className="hl-group-label">Tap to log a dose now</p>
          <div className="hl-chips">{profile.medicines.map((name) => <button type="button" className="hl-chip" key={name} onClick={() => { const time = nowTime(); onEdit((current) => ({ ...current, doses: [...current.doses, { time, name }] })); toast(`${name} logged at ${time}`); }}><Plus />{name}</button>)}</div>
          {!profile.medicines.length && <p className="hl-hint">Add medicines with Edit lists.</p>}
        </Card>}
        {note}
        {saved && <button type="button" className="hl-remove-day" onClick={onRemove}><Trash2 />Remove this day’s entry</button>}
      </div>
    </div>
    <div className="hl-save-bar">
      <div className="hl-save-summary"><b>{self ? dayLabel(day) : `${profile.name} · ${dayLabel(day)}`}</b>{status}</div>
      {dirty && <button type="button" className="hl-btn secondary small" onClick={onDiscard}>Discard</button>}
      <button type="button" className="hl-btn primary" disabled={saving || (!dirty && Boolean(saved))} onClick={onSave}><Check />{saving ? "Saving…" : !dirty && saved ? "Saved" : saved ? "Save changes" : "Save day"}</button>
    </div>
  </>;
}

function TemperatureEditor({ draft, onEdit }: { draft: Draft; onEdit: (change: (draft: Draft) => Draft) => void }) {
  const [time, setTime] = useState("");
  const [value, setValue] = useState("");
  const add = () => {
    const reading = Number(value.replace(",", "."));
    if (!(reading >= 34 && reading <= 43)) { toast.error("Enter a temperature from 34 to 43 °C."); return; }
    const at = /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : nowTime();
    onEdit((current) => ({ ...current, temps: [...current.temps, { time: at, value: Math.round(reading * 10) / 10 }].sort((a, b) => a.time.localeCompare(b.time)) }));
    setValue(""); setTime("");
  };
  return <>
    <ul className="hl-readings">{draft.temps.map((item, index) => <li key={`${item.time}-${index}`}><span><b>{item.value.toFixed(1)} °C</b> <span className="time">{item.time}</span></span>
      {item.value >= FEVER && <span className="hl-fever"><Thermometer />Fever</span>}
      <button type="button" className="hl-remove" aria-label={`Remove ${item.value.toFixed(1)} °C reading`} onClick={() => onEdit((current) => ({ ...current, temps: current.temps.filter((_, other) => other !== index) }))}><X /></button></li>)}</ul>
    <div className="hl-add-row">
      <label className="hl-field"><span>Time</span><input type="time" value={time} onChange={(event) => setTime(event.target.value)} aria-describedby="hl-time-hint" /></label>
      <label className="hl-field"><span>Temperature</span><span className="hl-unit"><input inputMode="decimal" placeholder="37.8" value={value} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") add(); }} /><em>°C</em></span></label>
      <button type="button" className="hl-btn small primary" onClick={add}>Add</button>
    </div>
    <p className="hl-hint" id="hl-time-hint">Leave the time empty to use the current time.</p>
  </>;
}

/* ---------- Dashboards ---------- */
function PeriodFilter({ period, years, onPeriod }: { period: HealthPeriod; years: number[]; onPeriod: (period: HealthPeriod) => void }) {
  const earlier = period.startsWith("y") ? period.slice(1) : "";
  return <div className="hl-filter" role="group" aria-label="Period">{([["30", "30 days"], ["90", "90 days"], ["year", "This year"]] as const).map(([value, label]) =>
    <button type="button" key={value} aria-pressed={period === value} onClick={() => onPeriod(value)}>{label}</button>)}
    {years.length > 0 && <select className={classes("hl-year-pick", earlier && "active")} aria-label="Show an earlier year" value={earlier}
      onChange={(event) => onPeriod(event.target.value ? `y${Number(event.target.value)}` : "year")}>
      <option value="">Earlier year</option>{years.map((year) => <option key={year} value={year}>{year}</option>)}</select>}
  </div>;
}
function ColorByFilter({ options, value, onChange }: { options: Array<[string, string]>; value: string; onChange: (value: string) => void }) {
  return <div className="hl-colorby" role="group" aria-label="Colour days by">{options.map(([option, label]) => <button type="button" key={option} aria-pressed={value === option} onClick={() => onChange(option)}>{label}</button>)}</div>;
}
function Delta({ value, better, text }: { value: number; better: "up" | "down"; text: string }) {
  const flat = Math.abs(value) < 0.05, good = better === "up" ? value > 0 : value < 0;
  const tone = flat ? "flat" : good ? "good" : "bad";
  return <span className={`hl-delta ${tone}`}>{flat ? <Check /> : value > 0 ? <ArrowUp /> : <ArrowDown />}{text}</span>;
}
/** "+0.4 vs …", "−3 vs …", or "No change vs …" once the change rounds to zero. */
function signedChange(value: number, digits: number, versus: string) {
  const rounded = Number(value.toFixed(digits));
  if (rounded === 0) return `No change ${versus}`;
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded).toFixed(digits)} ${versus}`;
}
const Footnote = () => <p className="hl-footnote">These figures describe your own log. They are not medical advice.</p>;

function SelfDashboard({ profile, entries, today, period, years: pastYears, onPeriod, colorBy, onColorBy, showPrivate, onPrivate, onLog, canManage }: {
  profile: HealthProfile; entries: Map<string, HealthDay>; today: string; period: HealthPeriod; years: number[]; onPeriod: (period: HealthPeriod) => void;
  colorBy: string; onColorBy: (value: string) => void; showPrivate: boolean; onPrivate: () => void; onLog: () => void; canManage: boolean;
}) {
  const range = periodRange(period, today), previous = periodRange(period, today, 1);
  const rows = entriesBetween(entries, range.from, range.to);
  const privateIds = new Set(profile.habits.filter((habit) => habit.group === "private").map((habit) => habit.id));
  const labelOf = (id: string) => profile.habits.find((habit) => habit.id === id)?.label ?? id;
  const visibleHabits = profile.habits.filter((habit) => habit.group !== "private");
  const counters = new Map(profile.habits.map((habit) => [habit.id, habitCounter(profile.habits, habit.id)]));
  const has = (entry: HealthDay, habitId: string) => (counters.get(habitId)?.(entry) ?? 0) > 0;
  /** "Includes Sip as ½ a day, Shot" for a habit that others count toward. */
  const parts = (habit: HealthHabit) => profile.habits.filter((item) => item.counts_toward?.id === habit.id && (showPrivate || item.group !== "private"))
    .map((item) => item.counts_toward!.factor === 1 ? item.label : `${item.label} as ${item.counts_toward!.factor === 0.5 ? "½" : item.counts_toward!.factor} a day`);
  const filter = <PeriodFilter period={period} years={pastYears} onPeriod={onPeriod} />;
  if (!rows.length) return <>{filter}<div className="hl-card hl-empty"><span className="hl-mini-icon"><ChartColumn /></span><h3>No entries {range.label}</h3>
    <p>Log a day and the dashboard fills in from there.</p>{canManage && <button type="button" className="hl-btn primary" onClick={onLog}>Log today</button>}</div></>;

  const scores = rows.flatMap((row) => row.entry.score == null ? [] : [row.entry.score]);
  const average = mean(scores);
  const previousAverage = mean(entriesBetween(entries, previous.from, previous.to).flatMap((row) => row.entry.score == null ? [] : [row.entry.score]));
  const byYear = isYearPeriod(period);
  const versus = byYear ? `vs ${previous.label}` : `vs the ${range.days} days before`;
  const unwellDays = rows.filter((row) => isUnwell(row.entry, "self")).length;
  const nights = rows.flatMap((row) => row.entry.sleep ? [row.entry.sleep] : []);
  const usage = new Map(profile.habits.map((habit) => [habit.id, habitShare(rows, habit.id, profile.habits)]));
  // In an earlier year, a habit first logged later was not tracked yet: leave it out instead of showing 0%.
  const trackedBy = (habit: HealthHabit) => range.to >= today || (firstLogged(entries, habit.id, profile.habits) ?? "9999") <= range.to;
  const targeted = profile.habits.filter((habit) => habit.target && (showPrivate || habit.group !== "private") && trackedBy(habit));
  const keyHabit = visibleHabits.find((habit) => habit.target?.direction === "min") ?? visibleHabits.find((habit) => habit.target);
  const featured = [...visibleHabits].sort((a, b) => Number(Boolean(b.target)) - Number(Boolean(a.target)) || (usage.get(b.id)?.count ?? 0) - (usage.get(a.id)?.count ?? 0))
    .filter((habit) => (usage.get(habit.id)?.count ?? 0) > 0 || habit.target).slice(0, 4);

  const buckets = periodBuckets(period, today), per = byYear ? "month" : "week";
  const bucketLabels = buckets.map((bucket) => bucket.label), bucketLongs = buckets.map((bucket) => bucket.long);
  const bucketRows = buckets.map((bucket) => entriesBetween(entries, bucket.from, bucket.to));
  const habitSeries = featured.map((habit) => ({ habit, values: bucketRows.map((list) => habitShare(list, habit.id, profile.habits).count) }));
  const weighted = visibleHabits.filter((habit) => habit.weight !== null);
  const indexValues = bucketRows.map((list) => weightedIndex(list, weighted, profile.habits));
  const formula = weighted.map((habit, index) => `${index ? (habit.weight! < 0 ? " − " : " + ") : habit.weight! < 0 ? "−" : ""}${habit.label} × ${Math.abs(habit.weight!)}`).join("");

  let sleepValues: Array<number | null>, sleepLabels: string[], sleepLongs: string[];
  if (period === "30") {
    const days = Array.from({ length: range.days }, (_, index) => addDays(range.from, index));
    sleepValues = days.map((date) => { const sleep = entries.get(date)?.sleep; return sleep ? Math.round(sleep.total / 6) / 10 : null; });
    sleepLabels = days.map(shortDate); sleepLongs = days.map((date) => `Night before ${dayLabel(date)}`);
  } else {
    sleepValues = bucketRows.map((list) => { const value = mean(list.flatMap((row) => row.entry.sleep ? [row.entry.sleep.total] : [])); return value == null ? null : Math.round(value / 6) / 10; });
    sleepLabels = bucketLabels; sleepLongs = bucketLongs.map((label) => `Average, ${label}`);
  }
  const insightHabits = [visibleHabits.find((habit) => habit.group === "limit" && (usage.get(habit.id)?.count ?? 0) > 0), visibleHabits.find((habit) => habit.group === "good" && (usage.get(habit.id)?.count ?? 0) > 0)]
    .filter((habit): habit is HealthHabit => Boolean(habit));
  const average0 = (values: Array<number | null>) => mean(values.filter((value): value is number => value != null));

  const supplementCounts = [...new Set(rows.flatMap((row) => row.entry.supplements))].map((name) => ({ name, count: rows.filter((row) => row.entry.supplements.includes(name)).length }))
    .sort((a, b) => b.count - a.count).slice(0, 7);
  const unwell = episodes(entries, range.from, range.to, "self");
  const firstDay = [...entries.keys()].sort()[0] ?? today;
  const streaks = visibleHabits.filter((habit) => habit.group === "limit" && !habit.counts_toward).map((habit) => ({ habit, ...habitStreak(entries, habit.id, firstDay, today, profile.habits) }))
    .filter((item) => item.everLogged).sort((a, b) => b.days - a.days).slice(0, 6);
  const yearly = profile.habits.filter((habit) => habit.target && (showPrivate || habit.group !== "private"))
    .map((habit) => ({ habit, points: yearlyShares(entries, habit.id, today, profile.habits) })).filter((item) => item.points.length > 0);
  const scoreYears = yearlyScores(entries, today);
  const years = [...new Set([...scoreYears.map((point) => point.year), ...yearly.flatMap((item) => item.points.map((point) => point.year))])].sort();
  const colorOptions: Array<[string, string]> = [["score", "Wellbeing"], ["unwell", "Unwell"], ...featured.slice(0, 3).map((habit): [string, string] => [`habit:${habit.id}`, habit.label])];
  // The spreadsheet's "Analysis" table and charts (B-118): weighted habits first, then other habits logged that year, at most eight columns.
  const tableYear = /^y\d{4}$/.test(period) ? Number(period.slice(1)) : Number(today.slice(0, 4));
  const earlierYear = tableYear !== Number(today.slice(0, 4));
  const yearRows = entriesBetween(entries, `${tableYear}-01-01`, `${tableYear}-12-31`);
  const pool = profile.habits.filter((habit) => showPrivate || habit.group !== "private");
  const tableHabits = [...pool.filter((habit) => habit.weight !== null), ...pool.filter((habit) => habit.weight === null && habitShare(yearRows, habit.id, profile.habits).count > 0)].slice(0, 8);
  const monthly = monthlyTable(entries, tableHabits, weighted, profile.habits, tableYear, today);
  const monthLines = (monthly.columns.some((column) => column.habit.weight !== null) ? monthly.columns.filter((column) => column.habit.weight !== null) : monthly.columns).slice(0, 6);
  const monthLabels = monthly.months.map((cell) => cell.label), monthLongs = monthly.months.map((cell) => cell.long);
  const indexText = (value: number | null) => value == null ? "–" : value.toFixed(1);
  const monthTable: Table = {
    head: ["Month", ...monthly.columns.map((column) => column.habit.label), ...(weighted.length ? ["Index"] : [])],
    rows: monthly.months.map((cell, index) => [cell.long, ...monthly.columns.map((column) => formatCount(column.values[index])), ...(weighted.length ? [indexText(monthly.index[index])] : [])]),
    foot: [["Total", ...monthly.columns.map((column) => formatCount(column.total)), ...(weighted.length ? [indexText(monthly.indexTotal)] : [])],
      ["Average", ...monthly.columns.map((column) => formatCount(column.average)), ...(weighted.length ? [indexText(monthly.indexAverage)] : [])]],
  };
  const compareYears = comparisonYears(entries);
  const compareOptions: Array<[string, string]> = tableHabits.map((habit) => [habit.id, habit.label]);
  // Opens on the habit with the most days that year, as the spreadsheet compares its most frequent habit across years.
  const compareInitial = monthly.columns.reduce<typeof monthly.columns[number] | null>((top, column) => !top || column.total > top.total ? column : top, null)?.habit.id;
  const activeColor = colorOptions.some(([value]) => value === colorBy) ? colorBy : "score";
  const heatRows: string[][] = [];
  for (let date = range.to; date >= range.from && heatRows.length < 400; date = addDays(date, -1)) {
    const entry = entries.get(date);
    heatRows.push([dayLabel(date), entry ? String(entry.score ?? "–") : "not logged", entry ? entry.habits.filter((id) => showPrivate || !privateIds.has(id)).map(labelOf).join(", ") : "", entry ? noteLine(entry.note) : ""]);
  }

  return <>
    {filter}
    <div className="hl-dash">
      <section className="hl-card hl-full"><div className="hl-hero"><div>
        <div className="hl-hero-value">{average == null ? "–" : average.toFixed(1)}<small> / 10</small></div>
        <p className="hl-hero-label">Average wellbeing, {range.label}</p>
        {average != null && previousAverage != null && <Delta value={average - previousAverage} better="up" text={signedChange(average - previousAverage, 1, versus)} />}
      </div><div className="hl-hero-side"><b>{rows.length} of {range.days}</b><span>days logged</span></div></div></section>
      <div className="hl-kpis hl-full">
        <div className="hl-kpi"><span>Unwell days</span><b>{unwellDays}</b><small>{range.label}</small></div>
        <div className="hl-kpi"><span>Average sleep</span><b>{nights.length ? formatMinutes(mean(nights.map((night) => night.total))!) : "–"}</b><small>{plural(nights.length, "night")}</small></div>
        {keyHabit ? <div className="hl-kpi"><span>{keyHabit.label} days</span><b>{percent(usage.get(keyHabit.id)?.share ?? 0)}</b><small>target {keyHabit.target!.direction === "min" ? "at least" : "under"} {percent(keyHabit.target!.percent / 100)}</small></div>
          : <div className="hl-kpi"><span>Days logged</span><b>{rows.length}</b><small>of {range.days}</small></div>}
      </div>
      {streaks.length > 0 && <Card title="Streaks" sub="Days since you last logged each one">
        <ul className="hl-streaks">{streaks.map((item) => <li key={item.habit.id}><span className="hl-mini-icon"><Flame /></span>
          <div><strong>Without {item.habit.label.toLocaleLowerCase()}</strong><small>Since {shortDate(item.start)}{item.start.slice(0, 4) !== today.slice(0, 4) ? ` ${item.start.slice(0, 4)}` : ""}{item.days >= item.best ? " · your best" : ` · best ${item.best} days`}</small></div>
          <div className="days">{item.days}<small> days</small></div></li>)}</ul>
      </Card>}
      <Card title="Targets" sub={`Share of logged days, ${range.label}`} table={targeted.length ? { head: ["Habit", "Days", "Share", "Target"], rows: targeted.map((habit) => {
        const share = usage.get(habit.id)!; return [habit.label, `${formatCount(share.count)}/${share.total}`, percent(share.share), `${habit.target!.direction === "min" ? "≥" : "<"} ${percent(habit.target!.percent / 100)}`];
      }) } : null}>
        {targeted.length ? <ul className="hl-meters">{targeted.map((habit) => {
          const share = usage.get(habit.id)!, goal = habit.target!.percent / 100, status = targetStatus(habit.target!, share.share);
          const scale = Math.max(goal * 2, share.share * 1.15, 0.02);
          const StatusIcon = status.status === "good" ? Check : status.status === "attention" && habit.target!.direction === "min" ? ArrowDown : TriangleAlert;
          return <li key={habit.id} className={`st-${status.status}`}><span className="hl-meter-name">{habit.label}{habit.group === "private" && <Lock className="hl-inline-icon" />}</span><span className="hl-meter-fig">{percent(share.share)}</span>
            <span className="hl-meter-track" {...tipProps(`${formatCount(share.count)} of ${share.total} days · ${percent(share.share)}`, `${habit.label}, target ${habit.target!.direction === "min" ? "at least" : "under"} ${percent(goal)}`, true)}>
              <span className="hl-meter-fill" style={{ width: `${Math.min(100, (share.share / scale) * 100)}%` }} /><span className="hl-meter-target" style={{ left: `${(goal / scale) * 100}%` }} /></span>
            <span className="hl-meter-status"><span className="hl-status"><StatusIcon />{status.label}</span><span>Target {habit.target!.direction === "min" ? "at least" : "under"} {percent(goal)} · {formatCount(share.count)} of {share.total} days</span></span>
            {parts(habit).length > 0 && <span className="hl-meter-parts">Includes {parts(habit).join(", ")}</span>}</li>;
        })}</ul> : <p className="hl-hint">Set a target on a habit with Edit lists, for example “Sport, at least 18% of days”.</p>}
        {privateIds.size > 0 && <button type="button" className="hl-private-toggle" aria-expanded={showPrivate} onClick={onPrivate}><span><Lock />{showPrivate ? "Hide private habits" : "Show private habits"}</span>{showPrivate ? <ChevronUp /> : <ChevronDown />}</button>}
        {showPrivate && <ul className="hl-meters">{profile.habits.filter((habit) => habit.group === "private" && !habit.target).map((habit) => { const share = usage.get(habit.id)!; return <li key={habit.id}>
          <span className="hl-meter-name">{habit.label}</span><span className="hl-meter-fig">{percent(share.share)}</span><span className="hl-meter-status"><span>{formatCount(share.count)} of {share.total} days · no target</span></span></li>; })}</ul>}
      </Card>
      <Card title="Day by day" sub="Each square is one day. Point at it for details." wide table={{ head: ["Day", "Wellbeing", "Habits", "Note"], rows: heatRows }}>
        <ColorByFilter options={colorOptions} value={activeColor} onChange={onColorBy} />
        <Heatmap entries={entries} from={range.from} to={range.to} today={today} kind="self" colorBy={activeColor} habitLabel={labelOf} showPrivate={showPrivate} privateIds={privateIds} has={has} colorLabel={colorOptions.find(([value]) => value === activeColor)?.[1] ?? "Wellbeing"} />
      </Card>
      {habitSeries.length > 0 && <Card title={`Habits by ${per}`} sub={`Days with each habit, per ${per}`} table={{ head: [per === "month" ? "Month" : "Week of", ...habitSeries.map((item) => item.habit.label)], rows: buckets.map((bucket, index) => [bucket.long, ...habitSeries.map((item) => formatCount(item.values[index]))]) }}>
        <div className="hl-mini-grid">{habitSeries.map((item) => <div className="hl-mini" key={item.habit.id}><h4>{item.habit.label}</h4><Columns values={item.values} labels={bucketLabels} longs={bucketLongs} format={formatCount} unit=" days" /></div>)}</div>
      </Card>}
      {weighted.length > 0 && <Card title="Habit index" sub={`${formula}. Lower is better.`} table={{ head: [per === "month" ? "Month" : "Week of", "Index"], rows: buckets.map((bucket, index) => [bucket.long, indexValues[index] == null ? "–" : indexValues[index]!.toFixed(1)]) }}>
        <LineChart values={indexValues} labels={bucketLabels} longs={bucketLongs} zero format={(value) => value.toFixed(1)} />
      </Card>}
      {monthly.columns.length > 0 && <Card title={`Month by month, ${tableYear}`} sub={`Days with each habit in each month${weighted.length ? ", and the habit index" : ""}, as in your spreadsheet.${earlierYear ? "" : " Pick an earlier year above to see another year."}`} full table={monthTable}>
        {monthly.months.length > 1 ? <><MultiLine series={monthLines.map((column) => ({ label: column.habit.label, values: column.values }))} labels={monthLabels} longs={monthLongs} format={formatCount} unit=" days" />
          <Legend items={monthLines.map((column) => column.habit.label)} /></> : <p className="hl-hint">The chart appears from the second month of the year.</p>}
        <div className="hl-table-wrap hl-month-table"><DataTable {...monthTable} /></div>
      </Card>}
      {compareYears.length > 1 && compareOptions.length > 0 && <YearComparisonCard title="Year comparison" sub="Days with the chosen habit in each month, one line per year. Not affected by the period above."
        options={compareOptions} initial={compareInitial} years={compareYears} series={(id, year) => monthlyCounts(entries, year, id, today, profile.habits)} />}
      <Card title="Sleep" sub={period === "30" ? "Hours each night" : `Average hours per ${per}`} table={{ head: ["Night", "Hours"], rows: sleepLabels.map((_, index) => [sleepLongs[index], sleepValues[index] == null ? "–" : String(sleepValues[index])]) }}>
        <div className="hl-sleep-tiles"><div><span>Total</span><b>{nights.length ? formatMinutes(mean(nights.map((night) => night.total))!) : "–"}</b></div>
          <div><span>Deep</span><b>{average0(nights.map((night) => night.deep)) == null ? "–" : `${Math.round(average0(nights.map((night) => night.deep))!)} m`}</b></div>
          <div><span>REM</span><b>{average0(nights.map((night) => night.rem)) == null ? "–" : `${Math.round(average0(nights.map((night) => night.rem))!)} m`}</b></div></div>
        {nights.length ? <Columns values={sleepValues} labels={sleepLabels} longs={sleepLongs} width={320} height={110} format={(value) => `${value} h`} max={Math.max(9.5, ...sleepValues.filter((value): value is number => value != null))} reference={{ value: 7, label: "7 h" }} />
          : <p className="hl-hint">No sleep logged {range.label}.</p>}
        {insightHabits.length > 0 && nights.length > 0 && <ul className="hl-insights">{insightHabits.map((habit) => {
          const result = sleepAfter(entries, range.from, range.to, habit.id, profile.habits);
          return <li key={habit.id}><Sparkles />{result.difference == null ? <span>{habit.label}: not enough nights yet to compare sleep <small>({result.nights})</small></span>
            : result.difference === 0 ? <span>After {habit.label.toLocaleLowerCase()} days you sleep <b>about the same</b> as after other days <small>({plural(result.nights, "night")})</small></span>
            : <span>After {habit.label.toLocaleLowerCase()} days you sleep <b>{Math.abs(result.difference)} min {result.difference < 0 ? "less" : "more"}</b> than after other days <small>({plural(result.nights, "night")})</small></span>}</li>;
        })}</ul>}
      </Card>
      <Card title="Supplements" sub={`Share of logged days, ${range.label}`} table={supplementCounts.length ? { head: ["Supplement", "Days", "Share"], rows: supplementCounts.map((item) => [item.name, String(item.count), percent(item.count / rows.length)]) } : null}>
        {supplementCounts.length ? <ul className="hl-hbars">{supplementCounts.map((item) => <li key={item.name} {...tipProps(`${item.count} of ${rows.length} days`, item.name)}><span className="name">{item.name}</span>
          <span className="track"><span className="fill" style={{ width: `${(item.count / rows.length) * 100}%` }} /></span><span className="fig">{percent(item.count / rows.length)}</span></li>)}</ul>
          : <p className="hl-hint">No supplements logged {range.label}.</p>}
      </Card>
      <Card title="Unwell days" sub={`A symptom, ${FEVER} °C or more, or a score under 8`}>
        {unwell.length ? <ul className="hl-episodes">{unwell.map((item) => <li key={item.start}><span className="hl-mini-icon urgent"><Thermometer /></span>
          <div><strong>{item.name}</strong><small>{shortDate(item.start)}{item.end !== item.start ? ` – ${shortDate(item.end)}` : ""}{item.days.some((row) => row.entry.score != null) ? ` · lowest ${Math.min(...item.days.flatMap((row) => row.entry.score == null ? [] : [row.entry.score]))} / 10` : ""}</small></div>
          <span className="len">{plural(item.days.length, "day")}</span></li>)}</ul> : <p className="hl-hint">No unwell days {range.label}.</p>}
      </Card>
      {(yearly.length > 0 || scoreYears.length > 1) && <Card title="Year by year" sub="Average wellbeing and the share of logged days with each habit, per year. Not affected by the period above." wide
        table={years.length > 1 ? { head: ["Year", "Wellbeing", ...yearly.map((item) => item.habit.label)], rows: years.map((year) => [String(year), (() => { const point = scoreYears.find((value) => value.year === year); return point ? point.average.toFixed(1) : "–"; })(),
          ...yearly.map((item) => { const point = item.points.find((value) => value.year === year); return point ? percent(point.share) : "–"; })]) } : null}>
        {years.length > 1 && yearly.length > 1 && <><MultiLine series={yearly.slice(0, 6).map((item) => ({ label: item.habit.label, values: years.map((year) => item.points.find((point) => point.year === year)?.share ?? null) }))}
          labels={years.map((year) => `’${String(year).slice(2)}`)} longs={years.map(String)} format={percent} />
          <Legend items={yearly.slice(0, 6).map((item) => item.habit.label)} /></>}
        {years.length > 1 ? <div className="hl-mini-grid">
          {scoreYears.length > 1 && <div className="hl-mini"><h4>Wellbeing</h4><p>Average score out of 10</p>
            <LineChart values={years.map((year) => scoreYears.find((point) => point.year === year)?.average ?? null)} labels={years.map((year) => `’${String(year).slice(2)}`)} longs={years.map(String)} width={160} height={80} format={(value) => value.toFixed(1)} /></div>}
          {yearly.map((item) => <div className="hl-mini" key={item.habit.id}><h4>{item.habit.label}{item.habit.group === "private" && <Lock className="hl-inline-icon" />}</h4><p>Target {item.habit.target!.direction === "min" ? "at least" : "under"} {percent(item.habit.target!.percent / 100)}</p>
          <LineChart values={years.map((year) => item.points.find((point) => point.year === year)?.share ?? null)} labels={years.map((year) => `’${String(year).slice(2)}`)} longs={years.map(String)} width={160} height={80} format={percent} reference={{ value: item.habit.target!.percent / 100, label: "" }} /></div>)}</div>
          : <p className="hl-hint">Appears once your log covers more than one year.</p>}
      </Card>}
    </div>
    <Footnote />
  </>;
}

function FamilyDashboard({ profile, entries, today, period, years, onPeriod, colorBy, onColorBy }: {
  profile: HealthProfile; entries: Map<string, HealthDay>; today: string; period: HealthPeriod; years: number[]; onPeriod: (period: HealthPeriod) => void; colorBy: string; onColorBy: (value: string) => void;
}) {
  const range = periodRange(period, today), previous = periodRange(period, today, 1);
  const rows = entriesBetween(entries, range.from, range.to);
  const unwell = rows.filter((row) => isUnwell(row.entry, "family"));
  const byYear = isYearPeriod(period);
  // A whole earlier year compares with the year before it; the current year is still running, so it does not.
  const previousUnwell = period === "year" || (byYear && range.label === "this year") ? null : entriesBetween(entries, previous.from, previous.to).filter((row) => isUnwell(row.entry, "family")).length;
  const list = episodes(entries, range.from, range.to, "family");
  const hottest = rows.reduce<{ value: number; date: string } | null>((top, row) => { const value = maxTemp(row.entry); return value && (!top || value > top.value) ? { value, date: row.date } : top; }, null);
  const doses = rows.reduce((sum, row) => sum + row.entry.doses.length, 0);
  const buckets = periodBuckets(period, today), per = byYear ? "month" : "week";
  const medicines = [...new Set(rows.flatMap((row) => row.entry.doses.map((dose) => dose.name)))].map((name) => ({ name, count: rows.filter((row) => row.entry.doses.some((dose) => dose.name === name)).length }))
    .sort((a, b) => b.count - a.count).slice(0, 4);
  const medicineSeries = medicines.map((item) => ({ ...item, values: buckets.map((bucket) => entriesBetween(entries, bucket.from, bucket.to).filter((row) => row.entry.doses.some((dose) => dose.name === item.name)).length) }));
  const symptomCounts = [...new Set(rows.flatMap((row) => row.entry.symptoms))].map((name) => ({ name, count: rows.filter((row) => row.entry.symptoms.includes(name)).length })).sort((a, b) => b.count - a.count);
  const topSymptom = Math.max(1, ...symptomCounts.map((item) => item.count));
  const options: Array<[string, string]> = [["unwell", "Unwell"], ["fever", "Fever"], ["medicine", "Medicine"]];
  const active = options.some(([value]) => value === colorBy) ? colorBy : "unwell";
  const delta = previousUnwell == null ? null : unwell.length - previousUnwell;
  const medicineOptions: Array<[string, string]> = medicineNames(entries).slice(0, 6).map((name) => [name, name]);
  const compareYears = comparisonYears(entries);
  return <>
    <PeriodFilter period={period} years={years} onPeriod={onPeriod} />
    <div className="hl-dash">
      <section className="hl-card hl-full"><div className="hl-hero"><div>
        <div className="hl-hero-value">{unwell.length}<small> unwell {unwell.length === 1 ? "day" : "days"}</small></div>
        <p className="hl-hero-label">{profile.name}, {range.label} · {plural(list.length, "episode")}</p>
        {delta != null && <Delta value={delta} better="down" text={signedChange(delta, 0, byYear ? `vs ${previous.label}` : `vs the ${range.days} days before`)} />}
      </div><div className="hl-hero-side"><b>{hottest ? `${hottest.value.toFixed(1)} °C` : "–"}</b><span>{hottest ? `highest, ${shortDate(hottest.date)}` : "no temperature"}</span></div></div></section>
      <div className="hl-kpis hl-full">
        <div className="hl-kpi"><span>Fever days</span><b>{rows.filter((row) => maxTemp(row.entry) >= FEVER).length}</b><small>{FEVER} °C or more</small></div>
        <div className="hl-kpi"><span>Medicine doses</span><b>{doses}</b><small>{range.label}</small></div>
        <div className="hl-kpi"><span>Well days</span><b>{range.days - unwell.length}</b><small>days with no entry count as well</small></div>
      </div>
      <Card title="Day by day" sub="Days without an entry count as well." wide table={{ head: ["Day", "Wellbeing", "Symptoms", "Medicine", "Note"], rows: [...rows].reverse().map((row) => [dayLabel(row.date), String(row.entry.score ?? "–"), row.entry.symptoms.join(", "), row.entry.doses.map((dose) => `${dose.name}${dose.time ? ` ${dose.time}` : ""}`).join(", "), noteLine(row.entry.note)]) }}>
        <ColorByFilter options={options} value={active} onChange={onColorBy} />
        <Heatmap entries={entries} from={range.from} to={range.to} today={today} kind="family" colorBy={active} habitLabel={(id) => id} showPrivate={false} privateIds={new Set()} colorLabel={options.find(([value]) => value === active)?.[1] ?? "Unwell"} />
      </Card>
      <Card title="Episodes" sub="Back-to-back unwell days grouped together">
        {list.length ? <ul className="hl-episodes">{list.map((item) => {
          const top = Math.max(0, ...item.days.map((row) => maxTemp(row.entry)));
          const given = [...new Set(item.days.flatMap((row) => row.entry.doses.map((dose) => dose.name)))].join(", ");
          return <li key={item.start}><span className="hl-mini-icon urgent"><Thermometer /></span><div><strong>{item.name}{item.end >= addDays(today, -1) && <span className="hl-ongoing">Ongoing</span>}</strong>
            <small>{shortDate(item.start)}{item.end !== item.start ? ` – ${shortDate(item.end)}` : ""}{top ? ` · up to ${top.toFixed(1)} °C` : ""}</small>{given && <small>{given}</small>}</div><span className="len">{plural(item.days.length, "day")}</span></li>;
        })}</ul> : <p className="hl-hint">{profile.name} was well {range.label}.</p>}
      </Card>
      <Card title={`Medicine by ${per}`} sub={`Days each medicine was given, per ${per}`} table={medicineSeries.length ? { head: [per === "month" ? "Month" : "Week of", ...medicineSeries.map((item) => item.name)], rows: buckets.map((bucket, index) => [bucket.long, ...medicineSeries.map((item) => String(item.values[index]))]) } : null}>
        {medicineSeries.length ? <div className="hl-mini-grid">{medicineSeries.map((item) => <div className="hl-mini" key={item.name}><h4>{item.name}</h4><Columns values={item.values} labels={buckets.map((bucket) => bucket.label)} longs={buckets.map((bucket) => bucket.long)} unit=" days" /></div>)}</div>
          : <p className="hl-hint">No medicine given {range.label}.</p>}
      </Card>
      {compareYears.length > 1 && medicineOptions.length > 0 && <YearComparisonCard title="Year comparison" sub={`Days ${profile.name} was given the chosen medicine in each month, one line per year. Not affected by the period above.`}
        options={medicineOptions} years={compareYears} series={(name, year) => monthlyDoseDays(entries, year, name, today)} format={String} />}
      <Card title="Symptoms" sub={`Days with each symptom, ${range.label}`} table={symptomCounts.length ? { head: ["Symptom", "Days"], rows: symptomCounts.map((item) => [item.name, String(item.count)]) } : null}>
        {symptomCounts.length ? <ul className="hl-hbars">{symptomCounts.map((item) => <li key={item.name} {...tipProps(plural(item.count, "day"), item.name)}><span className="name">{item.name}</span>
          <span className="track"><span className="fill" style={{ width: `${(item.count / topSymptom) * 100}%` }} /></span><span className="fig">{item.count}</span></li>)}</ul> : <p className="hl-hint">No symptoms logged.</p>}
      </Card>
    </div>
    <Footnote />
  </>;
}

/** Chart-free fallback keeps the log's main counts accessible after a render failure. */
function DashboardSummary({ profile, entries, today, period, years, onPeriod, onLog, canManage, showPrivate }: DashboardBoundaryProps) {
  const safeToday = validHealthDate(today) ? today : new Date().toISOString().slice(0, 10);
  const safePeriod = period === "30" || period === "90" || period === "year" || /^y\d{4}$/.test(period) ? period : "30";
  const clean = new Map<string, HealthDay>();
  for (const [date, entry] of entries) {
    if (!validHealthDate(date)) continue;
    const day = readHealthDay(entry);
    if (day) clean.set(date, day);
  }
  const range = periodRange(safePeriod, safeToday);
  const rows = entriesBetween(clean, range.from, range.to);
  const unwell = rows.filter((row) => isUnwell(row.entry, profile.kind));
  const scores = rows.flatMap((row) => row.entry.score == null ? [] : [row.entry.score]);
  const sleep = rows.flatMap((row) => row.entry.sleep ? [row.entry.sleep.total] : []);
  const targets = profile.kind === "self" ? profile.habits.filter((habit) => habit.target && (showPrivate || habit.group !== "private")).map((habit) => {
    const share = habitShare(rows, habit.id, profile.habits);
    return [habit.label, `${formatCount(share.count)} / ${share.total}`, percent(share.share),
      `${habit.target!.direction === "min" ? "At least" : "Under"} ${habit.target!.percent}%`];
  }) : [];
  const recent = [...rows].reverse().slice(0, 30).map((row) => [dayLabel(row.date), String(row.entry.score ?? "–"),
    profile.kind === "self" ? row.entry.habits.filter((id) => showPrivate || profile.habits.find((habit) => habit.id === id)?.group !== "private")
      .map((id) => profile.habits.find((habit) => habit.id === id)?.label ?? id).join(", ") : row.entry.symptoms.join(", "),
    noteLine(row.entry.note)]);
  return <>
    <div className="hl-card" role="alert"><h3>Dashboard summary</h3><p>Some charts could not be displayed. Your saved entries are available below.</p>
      {canManage && <button type="button" className="hl-btn secondary" onClick={onLog}>Open the log</button>}</div>
    <PeriodFilter period={safePeriod} years={years} onPeriod={onPeriod} />
    <div className="hl-kpis">
      <div className="hl-kpi"><span>{profile.kind === "self" ? "Days logged" : "Unwell days"}</span><b>{profile.kind === "self" ? rows.length : unwell.length}</b><small>{range.label}</small></div>
      <div className="hl-kpi"><span>{profile.kind === "self" ? "Average wellbeing" : "Fever days"}</span><b>{profile.kind === "self" ? mean(scores)?.toFixed(1) ?? "–" : rows.filter((row) => maxTemp(row.entry) >= FEVER).length}</b><small>{profile.kind === "self" ? "out of 10" : `${FEVER} °C or more`}</small></div>
      <div className="hl-kpi"><span>{profile.kind === "self" ? "Average sleep" : "Medicine doses"}</span><b>{profile.kind === "self" ? sleep.length ? formatMinutes(mean(sleep)!) : "–" : rows.reduce((sum, row) => sum + row.entry.doses.length, 0)}</b><small>{profile.kind === "self" ? plural(sleep.length, "night") : range.label}</small></div>
    </div>
    {profile.kind === "self" && targets.length > 0 && <section className="hl-card"><h3>Targets</h3><div className="hl-table-wrap"><DataTable head={["Habit", "Days", "Share", "Target"]} rows={targets} /></div></section>}
    {profile.kind === "self" && <section className="hl-card"><h3>Year by year</h3><div className="hl-table-wrap"><DataTable head={["Year", "Average wellbeing", "Days scored"]} rows={yearlyScores(clean, safeToday).map((item) => [String(item.year), item.average.toFixed(1), String(item.total)])} /></div></section>}
    {profile.kind === "family" && <section className="hl-card"><h3>Illness episodes</h3><div className="hl-table-wrap"><DataTable head={["Started", "Ended", "Days"]} rows={episodes(clean, range.from, range.to, "family").map((item) => [dayLabel(item.start), dayLabel(item.end), String(item.days.length)])} /></div></section>}
    <section className="hl-card"><h3>Recent entries</h3><div className="hl-table-wrap"><DataTable head={["Day", "Wellbeing", profile.kind === "self" ? "Habits" : "Symptoms", "Note"]} rows={recent} /></div></section>
    <Footnote />
  </>;
}

/* ---------- Sheets ---------- */
function HealthSheet({ title, description, onClose, children }: { title: string; description: string; onClose: () => void; children: ReactNode }) {
  return <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
    <SheetContent side="bottom" className="hl-sheet">
      <SheetHeader className="hl-sheet-head"><SheetTitle>{title}</SheetTitle><SheetDescription>{description}</SheetDescription></SheetHeader>
      <div className="hl-sheet-body">{children}</div>
    </SheetContent>
  </Sheet>;
}

function AddPersonSheet({ contacts, profiles, mutate, onClose, onAdded }: {
  contacts: Contact[]; profiles: HealthProfile[]; mutate: (payload: Record<string, unknown>) => Promise<SaveResult & { profile?: HealthProfile }>; onClose: () => void; onAdded: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [contact, setContact] = useState<Contact | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const tracked = new Set(profiles.map((item) => item.contact_id).filter(Boolean));
  const needle = query.trim().toLocaleLowerCase();
  const matches = needle ? contacts.filter((item) => !tracked.has(item.id) && item.name.toLocaleLowerCase().includes(needle)).slice(0, 6) : [];
  const add = async () => {
    setBusy(true);
    try {
      const result = await mutate({ type: "create-profile", profile: defaultProfile("family", name.trim(), contact?.id ?? null) });
      toast.success(`${name.trim()} added to the health log`); onClose(); if (result.profile?.id) onAdded(result.profile.id);
    } catch (cause) { toast.error(message(cause)); } finally { setBusy(false); }
  };
  return <HealthSheet title="Track someone’s health" description="For example a child or a parent. Their log is visible only in this module: never on their contact page or in exports." onClose={onClose}>
    <label className="hl-field"><span>Find in People (optional)</span><input value={query} placeholder="Search by name" onChange={(event) => setQuery(event.target.value)} /></label>
    {matches.length > 0 && <ul className="hl-pick-list">{matches.map((item) => <li key={item.id}><button type="button" aria-pressed={contact?.id === item.id} onClick={() => { setContact(item); setName(item.name.slice(0, 80)); setQuery(""); }}>{item.name}</button></li>)}</ul>}
    {contact && <p className="hl-linked"><Check />Linked to {contact.name} <button type="button" className="hl-link" onClick={() => setContact(null)}>Unlink</button></p>}
    <label className="hl-field"><span>Name shown in the health log</span><input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
    <p className="hl-hint">They start with common children’s medicines and symptoms. Edit the lists any time.</p>
    <div className="hl-sheet-actions"><button type="button" className="hl-btn secondary" onClick={onClose}>Cancel</button><button type="button" className="hl-btn primary" disabled={busy || !name.trim()} onClick={() => void add()}><UserPlus />Add person</button></div>
  </HealthSheet>;
}

function ListEditor({ label, values, onChange, max, placeholder }: { label: string; values: string[]; onChange: (values: string[]) => void; max: number; placeholder: string }) {
  const [text, setText] = useState("");
  const add = () => {
    const value = text.trim();
    if (!value) return;
    if (values.some((item) => item.toLocaleLowerCase() === value.toLocaleLowerCase())) { toast.error(`“${value}” is already on the list.`); return; }
    if (values.length >= max) { toast.error(`Use at most ${max} items.`); return; }
    onChange([...values, value.slice(0, 80)]); setText("");
  };
  return <fieldset className="hl-list-editor"><legend>{label}</legend>
    <div className="hl-chips">{values.map((item) => <span className="hl-chip static" key={item}>{item}<button type="button" aria-label={`Remove ${item}`} onClick={() => onChange(values.filter((value) => value !== item))}><X /></button></span>)}</div>
    <div className="hl-add-inline"><input value={text} placeholder={placeholder} aria-label={`Add to ${label.toLocaleLowerCase()}`} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }} />
      <button type="button" className="hl-btn small secondary" onClick={add}><Plus />Add</button></div>
  </fieldset>;
}

function ListsSheet({ profile, mutate, onClose, onDeleted }: { profile: HealthProfile; mutate: (payload: Record<string, unknown>) => Promise<SaveResult>; onClose: () => void; onDeleted: () => void }) {
  const [name, setName] = useState(profile.name);
  const [habits, setHabits] = useState<HealthHabit[]>(profile.habits.map((habit) => ({ ...habit, target: habit.target ? { ...habit.target } : null, ...(habit.counts_toward ? { counts_toward: { ...habit.counts_toward } } : {}) })));
  const [supplements, setSupplements] = useState(profile.supplements);
  const [medicines, setMedicines] = useState(profile.medicines);
  const [symptoms, setSymptoms] = useState(profile.symptoms);
  const [busy, setBusy] = useState(false);
  const setHabit = (index: number, change: Partial<HealthHabit>) => setHabits((current) => current.map((habit, other) => other === index ? { ...habit, ...change } : habit));
  const save = async () => {
    setBusy(true);
    try {
      const cleaned = habits.filter((habit) => habit.label.trim()).map((habit) => ({ ...habit, label: habit.label.trim() }));
      await mutate({ type: "update-profile", profile: { id: profile.id, kind: profile.kind, name: name.trim(), contact_id: profile.contact_id, habits: cleaned, supplements, medicines, symptoms } });
      toast.success("Lists saved"); onClose();
    } catch (cause) { toast.error(message(cause)); } finally { setBusy(false); }
  };
  const stopTracking = async () => {
    if (!window.confirm(`Stop tracking ${profile.name}? This deletes every entry in ${profile.name}’s health log and cannot be undone.`)) return;
    setBusy(true);
    try { await mutate({ type: "delete-profile", id: profile.id }); toast.success(`${profile.name} removed from the health log`); onClose(); onDeleted(); }
    catch (cause) { toast.error(message(cause)); } finally { setBusy(false); }
  };
  const self = profile.kind === "self";
  return <HealthSheet title={self ? "Edit your lists" : `Edit ${profile.name}`} description="Changes apply to new entries. Past days keep what was logged." onClose={onClose}>
    <label className="hl-field"><span>Name</span><input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
    {self && <fieldset className="hl-list-editor"><legend>Habits</legend>
      <p className="hl-hint">A target turns into a meter on the dashboard. A weight adds the habit to the habit index (positive for habits to limit, negative for good ones). “Counts toward” also adds a habit’s days to another habit, for example a small drink as half a drinking day.</p>
      <ul className="hl-habit-rows">{habits.map((habit, index) => { const isParent = habits.some((other) => other.counts_toward?.id === habit.id); const factor = habit.counts_toward?.factor ?? 1; return <li key={habit.id}>
        <input value={habit.label} maxLength={60} aria-label="Habit name" onChange={(event) => setHabit(index, { label: event.target.value })} />
        <select className="hl-h-group" value={habit.group} aria-label={`${habit.label} group`} onChange={(event) => setHabit(index, { group: event.target.value as HealthGroup })}>
          <option value="good">Good for you</option><option value="limit">Keep within limits</option><option value="private">Private</option></select>
        <select className="hl-h-target" value={habit.target?.direction ?? ""} aria-label={`${habit.label} target`} onChange={(event) => setHabit(index, { target: event.target.value ? { direction: event.target.value as "min" | "max", percent: habit.target?.percent ?? 10 } : null })}>
          <option value="">No target</option><option value="min">At least</option><option value="max">Under</option></select>
        {habit.target && <span className="hl-unit hl-h-pct"><input inputMode="decimal" aria-label={`${habit.label} target percentage`} value={String(habit.target.percent)} onChange={(event) => { const value = Number(event.target.value.replace(",", ".")); if (Number.isFinite(value)) setHabit(index, { target: { ...habit.target!, percent: value } }); }} /><em>%</em></span>}
        <span className="hl-unit hl-h-weight"><input inputMode="decimal" placeholder="Weight" aria-label={`${habit.label} index weight`} value={habit.weight == null ? "" : String(habit.weight)}
          onChange={(event) => { const raw = event.target.value.replace(",", ".").replace("−", "-"); setHabit(index, { weight: raw === "" || raw === "-" ? null : Number.isFinite(Number(raw)) ? Number(raw) : habit.weight }); }} /></span>
        <button type="button" className="hl-remove" aria-label={`Remove ${habit.label}`} onClick={() => setHabits((current) => current.filter((_, other) => other !== index)
          .map((other) => other.counts_toward?.id === habit.id ? { ...other, counts_toward: undefined } : other))}><Trash2 /></button>
        <span className="hl-habit-link"><span>Counts toward</span>
          <select value={habit.counts_toward?.id ?? ""} disabled={isParent} aria-label={`${habit.label} counts toward`}
            onChange={(event) => setHabit(index, { counts_toward: event.target.value ? { id: event.target.value, factor } : undefined })}>
            <option value="">{isParent ? "Other habits count toward this one" : "Nothing else"}</option>
            {habits.filter((other) => other.id !== habit.id && !other.counts_toward && other.label.trim()).map((other) => <option key={other.id} value={other.id}>{other.label}</option>)}</select>
          {habit.counts_toward && <select value={String(factor)} aria-label={`${habit.label} counts as`} onChange={(event) => setHabit(index, { counts_toward: { id: habit.counts_toward!.id, factor: Number(event.target.value) } })}>
            <option value="1">as a full day</option><option value="0.5">as half a day</option>{factor !== 1 && factor !== 0.5 && <option value={String(factor)}>as {factor} of a day</option>}</select>}
        </span>
      </li>; })}</ul>
      <button type="button" className="hl-btn small secondary" disabled={habits.length >= 40} onClick={() => setHabits((current) => [...current, { id: slugForHabit(`habit ${current.length + 1}`, current.map((habit) => habit.id)), label: "", group: "good", target: null, weight: null }])}><Plus />Add habit</button>
    </fieldset>}
    <ListEditor label={self ? "Supplements and medicine" : "Supplements"} values={supplements} onChange={setSupplements} max={60} placeholder="For example Vitamin D 2500" />
    {!self && <ListEditor label="Medicines" values={medicines} onChange={setMedicines} max={40} placeholder="For example Paracetamol syrup 5 ml" />}
    <ListEditor label="Symptoms" values={symptoms} onChange={setSymptoms} max={30} placeholder="For example Sore throat" />
    {!self && <button type="button" className="hl-remove-day" disabled={busy} onClick={() => void stopTracking()}><Trash2 />Stop tracking {profile.name}</button>}
    <div className="hl-sheet-actions"><button type="button" className="hl-btn secondary" onClick={onClose}>Cancel</button><button type="button" className="hl-btn primary" disabled={busy || !name.trim()} onClick={() => void save()}><Check />Save lists</button></div>
  </HealthSheet>;
}

/* ---------- Today card ---------- */
export function HealthTodayCard({ onOpen }: { onOpen: () => void }) {
  const { can } = useAuth();
  const { data, mutate } = useHealth(can("health.view"));
  const [busy, setBusy] = useState(false);
  if (!can("health.view") || !data) return null;
  const self = data.profiles.find((profile) => profile.kind === "self");
  const canManage = can("health.manage");
  const open = (id?: string) => { if (id) rememberHealthPerson(id); onOpen(); };
  if (!self) return canManage ? <section className="today-card hl-today"><div className="hl-today-head"><span className="hl-mini-icon"><HeartPulse /></span><div><strong>Health log</strong><p>Track how you feel in one tap a day. Private to you.</p></div></div>
    <div className="hl-today-actions"><button type="button" className="hl-btn small secondary" onClick={() => open()}>Start health log</button></div></section> : null;
  const entries = entriesFor(data, self.id), today = data.today, entry = entries.get(today), previous = entries.get(addDays(today, -1));
  const quickSave = async (day: HealthDay, label: string) => {
    setBusy(true);
    try {
      const result = await mutate({ type: "save-day", profile_id: self.id, date: today, entry: day, expected: null });
      toast.success(result.pending ? "Saved on this device. It will sync when you are back online." : label, {
        action: { label: "Undo", onClick: () => void mutate({ type: "save-day", profile_id: self.id, date: today, entry: null, expected: day }).catch((cause) => toast.error(message(cause))) },
      });
    } catch (cause) { toast.error(message(cause)); } finally { setBusy(false); }
  };
  const unwellFamily = data.profiles.filter((profile) => profile.kind === "family").flatMap((profile) => {
    const list = entriesFor(data, profile.id);
    const episode = list.has(today) ? null : ongoingEpisode(list, today, "family");
    return episode ? [{ profile, episode }] : [];
  });
  return <section className="today-card hl-today">
    <div className="hl-today-head"><span className="hl-mini-icon"><HeartPulse /></span><div><strong>{entry ? `Health logged · ${entry.score ?? "–"} / 10` : "How do you feel today?"}</strong>
      <p>{entry ? "Add habits, sleep or a note any time today." : canManage ? "One tap logs today. Details are optional." : "Not logged yet today."}</p></div></div>
    {!entry && canManage && <div className="hl-quick" role="group" aria-label="Log today’s wellbeing">{[6, 7, 8, 9, 10].map((score) =>
      <button type="button" key={score} disabled={busy} onClick={() => void quickSave(validateDay({ score }), `Today logged · ${score} / 10`)}>{score}</button>)}</div>}
    <div className="hl-today-actions">
      {!entry && canManage && previous?.score != null && <button type="button" className="hl-btn small secondary" disabled={busy}
        onClick={() => void quickSave(validateDay({ score: previous.score, supplements: previous.supplements }), `Today logged like yesterday · ${previous.score} / 10`)}><Repeat2 />Repeat yesterday</button>}
      <button type="button" className="hl-btn small secondary" onClick={() => open(self.id)}>{entry ? <><Pencil />Add details</> : "Open health log"}</button>
    </div>
    {unwellFamily.map(({ profile, episode }) => <div className="hl-today-family" key={profile.id}><span className="hl-mini-icon urgent"><Thermometer /></span>
      <div><b>{profile.name} · {episode.name}, day {episode.day}</b><small>Log today’s temperature and medicine</small></div>
      <button type="button" className="hl-btn small secondary" onClick={() => open(profile.id)}>Log</button></div>)}
  </section>;
}
