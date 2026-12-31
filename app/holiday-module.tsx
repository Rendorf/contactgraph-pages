"use client";
import { normalizeSearch } from "./search";

import { useEffect, useMemo, useState } from "react";
import { CalendarDays, History, Search, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Calendar } from "@/components/ui/calendar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "./auth-context";
import { MessageGenerator, MessageHistory, type Holiday, type Recipient } from "./message-generator";
import { nextOccurrence, occurrenceStart, occursOn } from "./holiday-dates";

export type { Holiday } from "./message-generator";

export function HolidayModule({ contacts, onOpenSettings, openHolidayId, onHolidayOpened }: { contacts: Recipient[]; onOpenSettings: () => void; openHolidayId?: string | null; onHolidayOpened?: () => void }) {
  const { can } = useAuth();
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedDate, setSelectedDate] = useState<Date>(new Date());
  const [month, setMonth] = useState<Date>(new Date());
  const [selectedHoliday, setSelectedHoliday] = useState<Holiday | null>(null);
  const [generatorOpen, setGeneratorOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [serverConfigured, setServerConfigured] = useState(false);
  const [model, setModel] = useState("");
  const [holidayQuery, setHolidayQuery] = useState("");

  useEffect(() => {
    Promise.all([
      fetch("/api/holidays").then((response) => { if (!response.ok) throw new Error(); return response.json() as Promise<{ holidays: Holiday[] }>; }),
      can("drafts.manage") ? fetch("/api/ai-availability").then((response) => response.json() as Promise<{ configured: boolean; model: string }>) : Promise.resolve({ configured: false, model: "" }),
    ]).then(([holidayBody, status]) => { setHolidays(holidayBody.holidays); setServerConfigured(status.configured); setModel(status.model); setLoading(false); }).catch(() => { setLoading(false); toast.error("Holiday calendar could not be loaded"); });
  }, []);
  useEffect(() => {
    const refresh = () => { void fetch("/api/holidays").then((response) => response.json() as Promise<{ holidays?: Holiday[] }>).then((body) => setHolidays(body.holidays ?? [])).catch(() => toast.error("Holiday calendar could not refresh.")); };
    window.addEventListener("contactgraph:collection:holidays", refresh);
    return () => window.removeEventListener("contactgraph:collection:holidays", refresh);
  }, []);

  useEffect(() => {
    if (!openHolidayId || loading) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const holiday = holidays.find((item) => item.id === openHolidayId);
      if (!holiday) return;
      const date = new Date();
      date.setHours(0, 0, 0, 0);
      setSelectedDate(date);
      setMonth(date);
      setSelectedHoliday(holiday);
      if (can("drafts.manage")) setGeneratorOpen(true);
      onHolidayOpened?.();
    });
    return () => { active = false; };
  }, [holidays, loading, onHolidayOpened, openHolidayId]);

  const markedDates = useMemo(() => holidays.map((holiday) => occurrenceStart(holiday, month.getFullYear())), [holidays, month]);
  const selectedDayHolidays = useMemo(() => holidays.filter((holiday) => occursOn(holiday, selectedDate)), [holidays, selectedDate]);
  const orderedHolidays = useMemo(() => {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const needle = normalizeSearch(holidayQuery);
    const rows = holidays
      .filter((holiday) => !needle || normalizeSearch(`${holiday.title} ${holiday.categories.join(" ")}`).includes(needle))
      .map((holiday) => nextOccurrence(holiday, today));
    return {
      upcoming: rows.filter((row) => !row.past).sort((a, b) => a.date.getTime() - b.date.getTime() || a.holiday.title.localeCompare(b.holiday.title)),
      past: rows.filter((row) => row.past).sort((a, b) => b.date.getTime() - a.date.getTime() || a.holiday.title.localeCompare(b.holiday.title)),
    };
  }, [holidays, holidayQuery]);
  const openGenerator = (holiday: Holiday) => { if (!can("drafts.manage")) return; setSelectedHoliday(holiday); setGeneratorOpen(true); };
  const selectHoliday = (holiday: Holiday, date: Date) => { setSelectedHoliday(holiday); setSelectedDate(date); setMonth(date); };

  return <div className="holiday-module">
    <div className="module-heading"><div><p className="eyebrow">Content calendar</p><h1 className="module-title">Holidays</h1><p className="module-subtitle">Choose an occasion and prepare a separate copy-ready message for every selected contact.</p></div><div className="holiday-heading-actions"><Button variant="outline" onClick={() => setHistoryOpen(true)}><History />Message history</Button><div className="holiday-count"><CalendarDays />{holidays.length} occasions in DuckDB</div></div></div>
    <div className="holiday-layout">
      <section className="holiday-calendar-card">
        {loading ? <div className="h-80 animate-pulse rounded-xl bg-[#edf3f5]" /> : <Calendar mode="single" selected={selectedDate} onSelect={(date) => date && setSelectedDate(date)} month={month} onMonthChange={setMonth} modifiers={{ holiday: markedDates }} modifiersClassNames={{ holiday: "holiday-calendar-day" }} className="w-full" />}
        <div className="holiday-calendar-legend"><span><i />Holiday or observance</span><small>Asia/Baku · annual events repeat by month and day</small></div>
      </section>
      <section className="holiday-day-panel">
        <header><div><span>{selectedDate.toLocaleDateString("en", { weekday: "long" })}</span><strong>{selectedDate.toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" })}</strong></div><small>{selectedDayHolidays.length} occasion{selectedDayHolidays.length === 1 ? "" : "s"}</small></header>
        {selectedDayHolidays.length ? <div className="holiday-cards">{selectedDayHolidays.map((holiday) => <article key={holiday.id}><div className="holiday-card-top"><div className="holiday-category-list">{holiday.categories.map((category) => <span key={category}>{category.replaceAll("_", " ")}</span>)}</div><span className={`holiday-verification ${holiday.verification.toLowerCase()}`}>{holiday.verification}</span></div><h2>{holiday.title}</h2><div className="holiday-meta"><span>{holiday.statutory_day_off ? "Statutory day off" : "Working day / observance"}</span>{holiday.templates && Object.keys(holiday.templates).length > 0 && <span>Approved wording available</span>}</div>{can("drafts.manage") && <Button onClick={() => openGenerator(holiday)}><Sparkles />Prepare messages</Button>}</article>)}</div> : <div className="holiday-empty"><CalendarDays /><strong>No occasion on this date</strong><span>Choose a marked day or browse the upcoming list below.</span></div>}
      </section>
    </div>
    <section className="holiday-month-list">
      <header><div><strong>Upcoming holidays and observances</strong><small>Nearest occasion first</small></div><span>{orderedHolidays.upcoming.length} upcoming</span></header>
      <div className="holiday-list-search"><Search /><Input value={holidayQuery} onChange={(event) => setHolidayQuery(event.target.value)} placeholder="Find a holiday" aria-label="Find a holiday" /></div>
      <div className="holiday-list-rows">{orderedHolidays.upcoming.map(({ holiday, date }) => <article className={selectedHoliday?.id === holiday.id ? "selected" : ""} key={holiday.id}>
        <button className="holiday-list-main" onClick={() => selectHoliday(holiday, date)}>
          <time><b>{date.toLocaleDateString("en", { month: "short" })}</b>{String(date.getDate()).padStart(2, "0")}</time>
          <span><strong>{holiday.title}</strong><small>{date.toLocaleDateString("en", { weekday: "short", year: "numeric" })} · {holiday.categories.map((item) => item.replaceAll("_", " ")).join(" · ")}</small></span>
        </button>
        {can("drafts.manage") && <Button size="sm" variant="outline" onClick={() => openGenerator(holiday)}><Sparkles />Generate</Button>}
      </article>)}</div>
      {orderedHolidays.past.length > 0 && <><div className="holiday-list-divider"><span>Past one-off dates</span><small>{orderedHolidays.past.length}</small></div><div className="holiday-list-rows past">{orderedHolidays.past.map(({ holiday, date }) => <article key={holiday.id}>
        <button className="holiday-list-main" onClick={() => selectHoliday(holiday, date)}><time><b>{date.toLocaleDateString("en", { month: "short" })}</b>{String(date.getDate()).padStart(2, "0")}</time><span><strong>{holiday.title}</strong><small>{date.toLocaleDateString("en", { year: "numeric" })} · {holiday.categories.map((item) => item.replaceAll("_", " ")).join(" · ")}</small></span></button>
        {can("drafts.manage") && <Button size="sm" variant="outline" onClick={() => openGenerator(holiday)}><Sparkles />Generate</Button>}
      </article>)}</div></>}
      {!loading && orderedHolidays.upcoming.length === 0 && orderedHolidays.past.length === 0 && <div className="holiday-list-none">No holidays match “{holidayQuery}”.</div>}
    </section>
    <MessageGenerator key={selectedHoliday?.id ?? "no-holiday"} holiday={selectedHoliday} contacts={contacts} open={generatorOpen} onOpenChange={setGeneratorOpen} serverConfigured={serverConfigured} model={model} onOpenSettings={onOpenSettings} />
    <MessageHistory open={historyOpen} onOpenChange={setHistoryOpen} contacts={contacts} serverConfigured={serverConfigured} />
  </div>;
}
