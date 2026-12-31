"use client";
import { normalizeSearch, searchMatches, searchRank } from "./search";

import { useEffect, useMemo, useState } from "react";
import { CalendarDays, Check, ClipboardList, Copy, History, KeyRound, Languages, Mail, Phone, RefreshCw, Save, Search, Send, Sparkles, Trash2, Undo2, UsersRound, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ContactMessageHistory } from "./contact-message-history";
import { useAuth } from "./auth-context";
import { GenerationDataNotice, RegenerateDataNotice, notesConsentKey } from "./data-use-notice";
import { daysUntilLabel, messageWithDetails, saveEach, upcomingHolidays } from "./holiday-dates";

export type Holiday = {
  id: string;
  title: string;
  start_date: string;
  end_date: string;
  recurrence: string[];
  categories: string[];
  description: string;
  source_ids: string[];
  verification: string;
  statutory_day_off: boolean;
  note_file: string;
  templates: Record<string, string>;
};

export type Recipient = {
  id: string;
  name: string;
  organization?: string;
  role?: string;
  interaction_type?: string;
  labels?: string[];
  emails?: Array<{ label?: string; address?: string }>;
  phones?: Array<{ label?: string; number?: string }>;
};
type GeneratedMessage = {
  sequence: number;
  holiday_id: string;
  holiday_title: string;
  contact_id: string;
  contact_name: string;
  language: string;
  content: string;
  model: string;
  status: "generated" | "sent";
  sent_at: string | null;
  created_at: string;
};
export const MAX_RECIPIENTS = 50;
const languageOptions = ["Azerbaijani", "English", "Russian"];
const emailsOf = (contact?: Recipient) => (contact?.emails ?? []).map((item) => item.address ?? "").filter(Boolean);
const phonesOf = (contact?: Recipient) => (contact?.phones ?? []).map((item) => item.number ?? "").filter(Boolean);
const withoutKey = <K,>(set: Set<K>, key: K) => { const next = new Set(set); next.delete(key); return next; };
const putMessage = async (sequence: number, payload: { content?: string; status?: "generated" | "sent" }) => {
  const response = await fetch(`/api/holiday-messages/${sequence}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  const body = await response.json().catch(() => ({})) as { status?: "generated" | "sent"; sent_at?: string | null; error?: string };
  if (!response.ok) throw new Error(body.error ?? "Message could not be saved");
  return body;
};

/** Occasion step for the Contacts entry point (B-134): the nearest upcoming occasions are proposed, any other can be found by search. */
function OccasionPicker({ holidays, loading, selectedId, onSelect }: { holidays: Holiday[]; loading: boolean; selectedId: string | undefined; onSelect: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const today = useMemo(() => new Date(), []);
  const upcoming = useMemo(() => upcomingHolidays(holidays, today), [holidays, today]);
  const proposals = upcoming.slice(0, 3);
  const matches = useMemo(() => {
    const needle = normalizeSearch(query);
    return upcoming.filter((row) => !needle || normalizeSearch(`${row.holiday.title} ${row.holiday.categories.join(" ")}`).includes(needle));
  }, [upcoming, query]);
  const chosenElsewhere = selectedId && !proposals.some((row) => row.holiday.id === selectedId) ? upcoming.find((row) => row.holiday.id === selectedId) : undefined;
  const option = (row: (typeof upcoming)[number]) => <button type="button" key={row.holiday.id} className="occasion-option" aria-pressed={row.holiday.id === selectedId} onClick={() => { onSelect(row.holiday.id); setBrowsing(false); }}>
    <time><b>{row.date.toLocaleDateString("en", { month: "short" })}</b>{String(row.date.getDate()).padStart(2, "0")}</time>
    <span><strong>{row.holiday.title}</strong><small>{row.date.toLocaleDateString("en", { weekday: "short", day: "numeric", month: "long" })} · {daysUntilLabel(row.date, today)}</small></span>
    {row.holiday.id === selectedId && <Check aria-hidden="true" />}
  </button>;
  return <section className="occasion-picker" aria-label="Occasion">
    <header><strong>Occasion</strong><small>{loading ? "Loading occasions…" : upcoming.length ? "Nearest upcoming is proposed" : "No upcoming occasions are recorded"}</small></header>
    {!loading && upcoming.length > 0 && <>
      <div className="occasion-options">{proposals.map(option)}{chosenElsewhere && option(chosenElsewhere)}</div>
      {browsing ? <div className="occasion-browse">
        <div className="recipient-search"><Search /><Input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find an occasion" aria-label="Find an occasion" /></div>
        <div className="occasion-options occasion-scroll">{matches.length ? matches.slice(0, 60).map(option) : <p className="occasion-none">No occasions match “{query}”.</p>}</div>
      </div> : <Button type="button" size="sm" variant="ghost" onClick={() => setBrowsing(true)}><CalendarDays />Choose another occasion</Button>}
    </>}
  </section>;
}

export function MessageGenerator({ holiday: fixedHoliday, holidays, holidaysLoading = false, initialContactIds, contacts, open, onOpenChange, serverConfigured, model, onOpenSettings }: {
  holiday: Holiday | null;
  /** When given, the dialog starts with an occasion step that proposes the nearest upcoming one. */
  holidays?: Holiday[];
  holidaysLoading?: boolean;
  initialContactIds?: string[];
  contacts: Recipient[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverConfigured: boolean;
  model: string;
  onOpenSettings: () => void;
}) {
  const [language, setLanguage] = useState("Azerbaijani");
  const [recipientQuery, setRecipientQuery] = useState("");
  const [recipientTag, setRecipientTag] = useState("");
  const [guidance, setGuidance] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set((initialContactIds ?? []).slice(0, MAX_RECIPIENTS)));
  const [chosenHolidayId, setChosenHolidayId] = useState<string | null>(null);
  const [messages, setMessages] = useState<GeneratedMessage[]>([]);
  const [showPicker, setShowPicker] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [dirtyIds, setDirtyIds] = useState<Set<number>>(() => new Set());
  const [workingId, setWorkingId] = useState<number | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [cardLanguages, setCardLanguages] = useState<Record<number, string>>({});
  const [historyContact, setHistoryContact] = useState<Recipient | null>(null);
  const choosingOccasion = holidays !== undefined;
  const proposedHoliday = useMemo(() => holidays ? upcomingHolidays(holidays, new Date())[0]?.holiday : undefined, [holidays]);
  const holiday = fixedHoliday ?? holidays?.find((item) => item.id === chosenHolidayId) ?? proposedHoliday ?? null;
  const tags = useMemo(() => {
    const counts = new Map<string, number>();
    contacts.forEach((contact) => (contact.labels ?? []).forEach((tag) => counts.set(tag, (counts.get(tag) ?? 0) + 1)));
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [contacts]);
  const filteredContacts = useMemo(() => {
    const needle = normalizeSearch(recipientQuery);
    return contacts.filter((contact) => {
      const matchesTag = !recipientTag || (contact.labels ?? []).includes(recipientTag);
      const searchable = [contact.name, contact.organization, contact.role, ...(contact.labels ?? []), ...(contact.emails ?? []).map((item) => item.address), ...(contact.phones ?? []).map((item) => item.number)].join(" ");
      return matchesTag && (!needle || searchMatches(searchable, recipientQuery));
    }).sort((a, b) => searchRank(a.name, recipientQuery) - searchRank(b.name, recipientQuery));
  }, [contacts, recipientQuery, recipientTag]);
  // B-023: consent to send notes is per request and per recipient set. It is stored with the key of the dialog state, holiday and recipients it was given for, so it reads as false as soon as the dialog reopens, the holiday changes, or a recipient is added or removed.
  const consentKey = notesConsentKey(open, holiday?.id, selectedIds);
  const [notesConsent, setNotesConsent] = useState({ key: "", value: false });
  const includeNotes = notesConsent.key === consentKey && notesConsent.value;
  const setIncludeNotes = (value: boolean) => setNotesConsent({ key: consentKey, value });
  const selectedContacts = useMemo(() => contacts.filter((contact) => selectedIds.has(contact.id)), [contacts, selectedIds]);
  const sentCount = messages.filter((message) => message.status === "sent").length;
  const toggleRecipient = (contactId: string) => setSelectedIds((current) => {
    const next = new Set(current);
    if (next.has(contactId)) next.delete(contactId);
    else if (next.size < MAX_RECIPIENTS) next.add(contactId);
    else toast.error(`Generate messages for up to ${MAX_RECIPIENTS} contacts at a time`);
    return next;
  });
  const selectFiltered = () => {
    const next = new Set(selectedIds);
    filteredContacts.forEach((contact) => { if (next.size < MAX_RECIPIENTS) next.add(contact.id); });
    setSelectedIds(next);
    if (filteredContacts.length + selectedIds.size > MAX_RECIPIENTS) toast.info(`The first ${MAX_RECIPIENTS} matching contacts were selected`);
  };
  const requestClose = (next: boolean) => {
    if (generating || savingAll) return;
    if (!next && dirtyIds.size > 0 && !window.confirm(`Discard ${dirtyIds.size} unsaved edit${dirtyIds.size === 1 ? "" : "s"}? The generated drafts stay in message history.`)) return;
    onOpenChange(next);
  };
  const generate = async () => {
    if (!holiday || !serverConfigured || selectedIds.size === 0) return;
    if (dirtyIds.size > 0 && !window.confirm(`Generating again replaces the cards on screen. Discard ${dirtyIds.size} unsaved edit${dirtyIds.size === 1 ? "" : "s"}?`)) return;
    setGenerating(true);
    setIncludeNotes(false);
    try {
      const response = await fetch("/api/holidays/generate-messages", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ holiday_id: holiday.id, language, contact_ids: [...selectedIds], guidance, include_notes: includeNotes }) });
      const body = await response.json().catch(() => ({})) as { messages?: GeneratedMessage[]; error?: string };
      if (!response.ok) throw new Error(body.error ?? "Message generation failed");
      setMessages(body.messages ?? []);
      setDirtyIds(new Set());
      setCardLanguages({});
      setShowPicker(false);
      toast.success(`${body.messages?.length ?? 0} personalized messages generated`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Message generation failed");
    } finally {
      setGenerating(false);
    }
  };
  const writeClipboard = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((current) => current === key ? null : current), 1500);
    } catch { toast.error("Copy failed. Select the text and copy it by hand."); }
  };
  const editMessage = (message: GeneratedMessage, content: string) => {
    setMessages((current) => current.map((item) => item.sequence === message.sequence ? { ...item, content } : item));
    setDirtyIds((current) => new Set(current).add(message.sequence));
  };
  const saveMessage = async (message: GeneratedMessage) => {
    if (!message.content.trim()) { toast.error("A message cannot be empty"); return; }
    setWorkingId(message.sequence);
    try {
      await putMessage(message.sequence, { content: message.content });
      setDirtyIds((current) => withoutKey(current, message.sequence));
      toast.success("Draft saved");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Draft could not be saved");
    } finally {
      setWorkingId(null);
    }
  };
  const saveAll = async () => {
    const pending = messages.filter((message) => dirtyIds.has(message.sequence));
    const empty = pending.filter((message) => !message.content.trim());
    const toSave = pending.filter((message) => message.content.trim());
    if (!toSave.length) { if (empty.length) toast.error("Empty messages cannot be saved"); return; }
    setSavingAll(true);
    try {
      const { saved, failed } = await saveEach(toSave, async (message) => { await putMessage(message.sequence, { content: message.content }); });
      setDirtyIds((current) => { const next = new Set(current); saved.forEach((message) => next.delete(message.sequence)); return next; });
      const notSaved = [...failed, ...empty];
      if (notSaved.length) toast.error(`Saved ${saved.length} of ${pending.length}. Not saved: ${notSaved.map((message) => message.contact_name).join(", ")}`);
      else toast.success(`Saved ${saved.length} of ${pending.length}`);
    } finally {
      setSavingAll(false);
    }
  };
  const regenerateMessage = async (message: GeneratedMessage) => {
    if (dirtyIds.has(message.sequence) && !window.confirm(`Replace your unsaved edit for ${message.contact_name} with a new draft?`)) return;
    const cardLanguage = cardLanguages[message.sequence] ?? message.language;
    setWorkingId(message.sequence);
    try {
      const response = await fetch("/api/holidays/regenerate-message", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ holiday_id: message.holiday_id, language: cardLanguage, contact_id: message.contact_id, guidance }) });
      const body = await response.json().catch(() => ({})) as { message?: GeneratedMessage; error?: string };
      if (!response.ok || !body.message) throw new Error(body.error ?? "Message could not be regenerated");
      const fresh = body.message;
      setMessages((current) => current.map((item) => item.sequence === message.sequence ? fresh : item));
      setDirtyIds((current) => withoutKey(current, message.sequence));
      setCardLanguages((current) => { const next = { ...current }; delete next[message.sequence]; return next; });
      toast.success(`New draft generated for ${fresh.contact_name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Message could not be regenerated");
    } finally {
      setWorkingId(null);
    }
  };
  const toggleSent = async (message: GeneratedMessage) => {
    const status = message.status === "sent" ? "generated" : "sent";
    setWorkingId(message.sequence);
    try {
      const body = await putMessage(message.sequence, { status });
      if (!body.status) throw new Error("Message status could not be changed");
      setMessages((current) => current.map((item) => item.sequence === message.sequence ? { ...item, status: body.status!, sent_at: body.sent_at ?? null } : item));
      toast.success(body.status === "sent" ? `Marked as sent to ${message.contact_name}` : "Returned to drafts");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Message status could not be changed"); }
    finally { setWorkingId(null); }
  };
  const busy = generating || savingAll;
  return <><Dialog open={open} onOpenChange={requestClose}>
    <DialogContent className="personal-message-dialog flex max-h-[calc(100dvh-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
      <DialogHeader className="shrink-0 border-b px-5 py-5 pr-12">
        <DialogTitle>{choosingOccasion ? "Congratulate selected contacts" : "Prepare individual messages"}</DialogTitle>
        <DialogDescription>{showPicker ? (choosingOccasion ? "Choose the occasion, check the recipients, then generate one message per person." : `${holiday?.title} · choose recipients, exclude anyone you do not want, then generate one message per person.`) : `${messages[0]?.holiday_title ?? holiday?.title ?? ""} · edit, save and copy each message. Nothing is sent from here.`}</DialogDescription>
      </DialogHeader>
      <div className="holiday-generator-body">
        <div className="holiday-api-key">
          <div><KeyRound /><span><strong>OpenAI integration</strong><small>{serverConfigured ? `Configured securely · ${model}` : "Add an API key once in Settings to enable generation"}</small></span></div>
          {!serverConfigured && <Button type="button" variant="outline" onClick={() => { onOpenChange(false); onOpenSettings(); }}>Open Settings</Button>}
        </div>
        {showPicker ? <>
          {choosingOccasion && <OccasionPicker holidays={holidays} loading={holidaysLoading} selectedId={holiday?.id} onSelect={setChosenHolidayId} />}
          <div className="recipient-controls">
            <label><span>Search contacts</span><div className="recipient-search"><Search /><Input value={recipientQuery} onChange={(event) => setRecipientQuery(event.target.value)} placeholder="Name, organization, email, phone…" /></div></label>
            <label><span>Filter by tag</span><NativeSelect className="w-full" value={recipientTag} onChange={(event) => setRecipientTag(event.target.value)}><NativeSelectOption value="">All tags</NativeSelectOption>{tags.map(([tag, count]) => <NativeSelectOption key={tag} value={tag}>{tag} ({count})</NativeSelectOption>)}</NativeSelect></label>
            <label><span>Message language</span><NativeSelect className="w-full" value={language} onChange={(event) => setLanguage(event.target.value)}>{languageOptions.map((option) => <NativeSelectOption key={option} value={option}>{option}</NativeSelectOption>)}</NativeSelect></label>
          </div>
          <GenerationDataNotice includeNotes={includeNotes} onChange={setIncludeNotes} disabled={generating} />
          <label className="generation-guidance"><span>Optional extra guidance</span><Textarea maxLength={2000} rows={2} value={guidance} onChange={(event) => setGuidance(event.target.value)} placeholder="Style, tone, details to mention, or anything to avoid…" /><small>Applied to every generated message. Factual and contact-specific guidance still takes priority.</small></label>
          <div className="recipient-actions"><span><strong>{selectedIds.size}</strong> selected · maximum {MAX_RECIPIENTS} per batch</span><div><Button size="sm" variant="outline" onClick={selectFiltered} disabled={filteredContacts.length === 0}>Select filtered ({filteredContacts.length})</Button><Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())} disabled={selectedIds.size === 0}>Clear</Button></div></div>
          <div className="recipient-picker-grid">
            <section><header><strong>Matching contacts</strong><span>{filteredContacts.length > 200 ? "First 200 shown" : `${filteredContacts.length} shown`}</span></header><div className="recipient-scroll">{filteredContacts.slice(0, 200).map((contact) => { const selected = selectedIds.has(contact.id); return <label className={selected ? "selected" : ""} key={contact.id}><input type="checkbox" checked={selected} onChange={() => toggleRecipient(contact.id)} /><span className="recipient-checkbox">{selected && <Check />}</span><span className="recipient-copy"><strong>{contact.name}</strong><small>{[contact.role, contact.organization].filter(Boolean).join(" · ") || "No organization details"}</small></span></label>; })}</div></section>
            <section><header><strong>Included recipients</strong><span>Review history or exclude</span></header><div className="recipient-scroll selected-list">{selectedContacts.length ? selectedContacts.map((contact) => <div key={contact.id}><span className="recipient-copy"><strong>{contact.name}</strong><small>{contact.interaction_type || "Address form unrecorded"}</small></span><Button size="icon" variant="ghost" onClick={() => setHistoryContact(contact)} aria-label={`Message history for ${contact.name}`}><History /></Button><Button size="icon" variant="ghost" onClick={() => toggleRecipient(contact.id)} aria-label={`Exclude ${contact.name}`}><X /></Button></div>) : <div className="recipient-empty"><UsersRound /><span>Select contacts from search results or a tag.</span></div>}</div></section>
          </div>
        </> : <>
          <div className="generated-message-summary">
            <div><Languages /><span><strong>{messages.length} message{messages.length === 1 ? "" : "s"} · {dirtyIds.size} unsaved · {sentCount} sent</strong><small>Drafts are saved in message history. Nothing is sent from here.</small></span></div>
            <div className="generated-message-summary-actions"><Button size="sm" onClick={() => void saveAll()} disabled={dirtyIds.size === 0 || busy}><Save />{savingAll ? "Saving…" : `Save all edits${dirtyIds.size ? ` (${dirtyIds.size})` : ""}`}</Button><Button size="sm" variant="outline" onClick={() => setShowPicker(true)} disabled={busy}>{choosingOccasion ? "Edit recipients or occasion" : "Edit recipients"}</Button></div>
          </div>
          <RegenerateDataNotice id="generator-regenerate-notice" guidance />
          <div className="personal-message-results">{messages.map((message) => {
            const contact = contacts.find((item) => item.id === message.contact_id);
            const name = contact?.name ?? message.contact_name;
            const dirty = dirtyIds.has(message.sequence);
            const working = workingId === message.sequence;
            const cardLanguage = cardLanguages[message.sequence] ?? message.language;
            return <article key={message.sequence} className={message.status === "sent" ? "sent" : ""}>
              <header><div><strong>{name}{message.status === "sent" && <span className="message-status sent">Sent</span>}</strong><small>{contact?.interaction_type || "Address form unrecorded"} · {message.language}</small></div>
                <div className="message-card-actions">
                  <Button size="sm" onClick={() => void writeClipboard(message.content, `m${message.sequence}`)}><Copy />{copied === `m${message.sequence}` ? "Copied" : "Copy"}</Button>
                  <Button size="sm" variant="outline" onClick={() => void writeClipboard(messageWithDetails(name, phonesOf(contact), emailsOf(contact), message.content), `d${message.sequence}`)}><ClipboardList />{copied === `d${message.sequence}` ? "Copied" : "Copy with details"}</Button>
                  <Button size="sm" variant="outline" onClick={() => void saveMessage(message)} disabled={!dirty || working || busy}><Save />{working && dirty ? "Saving…" : dirty ? "Save edit" : "Saved"}</Button>
                  <Button size="sm" variant="outline" onClick={() => void toggleSent(message)} disabled={working || busy}>{message.status === "sent" ? <Undo2 /> : <Send />}{message.status === "sent" ? "Mark unsent" : "Mark sent"}</Button>
                </div>
              </header>
              <div className="message-contact-details"><span><Mail />{emailsOf(contact).join(", ") || "Email not recorded"}</span><span><Phone />{phonesOf(contact).join(", ") || "Phone not recorded"}</span>{contact && <Button size="sm" variant="ghost" onClick={() => setHistoryContact(contact)}><History />History</Button>}</div>
              <label className="message-edit-label"><span>Editable draft{dirty ? " · unsaved changes" : ""}</span><Textarea value={message.content} maxLength={10000} onChange={(event) => editMessage(message, event.target.value)} aria-label={`Message for ${name}`} /></label>
              <div className="message-regenerate-row"><label><span>Language</span><NativeSelect value={cardLanguage} onChange={(event) => setCardLanguages((current) => ({ ...current, [message.sequence]: event.target.value }))} aria-label={`Language for ${name}`}>{languageOptions.map((option) => <NativeSelectOption key={option} value={option}>{option}</NativeSelectOption>)}</NativeSelect></label><Button size="sm" variant="outline" aria-describedby="generator-regenerate-notice" onClick={() => void regenerateMessage(message)} disabled={!serverConfigured || working || busy}><RefreshCw className={working && !dirty ? "animate-spin" : ""} />{working ? "Working…" : cardLanguage === message.language ? "Regenerate" : `Regenerate in ${cardLanguage}`}</Button></div>
            </article>;
          })}</div>
        </>}
      </div>
      <DialogFooter className="shrink-0 border-t px-5 py-4"><Button variant="outline" onClick={() => requestClose(false)} disabled={busy}>Close</Button>{showPicker && <Button onClick={() => void generate()} disabled={generating || !holiday || !serverConfigured || selectedIds.size === 0}><Sparkles />{generating ? `Generating ${selectedIds.size}…` : `Generate ${selectedIds.size || ""} message${selectedIds.size === 1 ? "" : "s"}`}</Button>}</DialogFooter>
    </DialogContent>
  </Dialog><Dialog open={historyContact !== null} onOpenChange={(next) => { if (!next) setHistoryContact(null); }}><DialogContent className="flex max-h-[calc(100dvh-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"><DialogHeader className="shrink-0 border-b px-5 py-5 pr-12"><DialogTitle>{historyContact?.name} · message history</DialogTitle><DialogDescription>All generated drafts and messages manually marked as sent for this contact.</DialogDescription></DialogHeader><div className="contact-history-dialog-body">{historyContact && <ContactMessageHistory contactId={historyContact.id} contactName={historyContact.name} refreshKey={messages.length} />}</div><DialogFooter className="shrink-0 border-t px-5 py-4"><Button variant="outline" onClick={() => setHistoryContact(null)}>Close</Button></DialogFooter></DialogContent></Dialog></>;
}

/** Contacts entry point (B-134): loads the occasions and the AI status, then opens the generator with the selected people. Mount it only while open, so each opening starts fresh. */
export function CongratulateDialog({ contacts, contactIds, open, onOpenChange, onOpenSettings }: {
  contacts: Recipient[];
  contactIds: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenSettings: () => void;
}) {
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  const [loading, setLoading] = useState(true);
  const [ai, setAi] = useState({ configured: false, model: "" });
  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/holidays").then(async (response) => { if (!response.ok) throw new Error("Occasions could not be loaded"); return (await response.json() as { holidays?: Holiday[] }).holidays ?? []; }),
      fetch("/api/ai-availability").then(async (response) => response.ok ? await response.json() as { configured: boolean; model: string } : { configured: false, model: "" }).catch(() => ({ configured: false, model: "" })),
    ]).then(([items, status]) => { if (active) { setHolidays(items); setAi(status); } })
      .catch((error) => toast.error(error instanceof Error ? error.message : "Occasions could not be loaded"))
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  return <MessageGenerator holiday={null} holidays={holidays} holidaysLoading={loading} initialContactIds={contactIds} contacts={contacts} open={open} onOpenChange={onOpenChange} serverConfigured={ai.configured} model={ai.model} onOpenSettings={onOpenSettings} />;
}

export function MessageHistory({ open, onOpenChange, contacts, serverConfigured }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contacts: Recipient[];
  serverConfigured: boolean;
}) {
  const { can } = useAuth();
  const [messages, setMessages] = useState<GeneratedMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [dirtyIds, setDirtyIds] = useState<Set<number>>(() => new Set());
  const [workingId, setWorkingId] = useState<number | null>(null);
  const [copied, setCopied] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    queueMicrotask(() => { if (active) setLoading(true); });
    fetch("/api/holiday-messages")
      .then(async (response) => {
        const body = await response.json().catch(() => ({})) as { messages?: GeneratedMessage[]; error?: string };
        if (!response.ok) throw new Error(body.error ?? "Message history could not be loaded");
        if (active) { setMessages(body.messages ?? []); setDirtyIds(new Set()); }
      })
      .catch((error) => toast.error(error instanceof Error ? error.message : "Message history could not be loaded"))
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open]);

  const filteredMessages = useMemo(() => {
    const needle = normalizeSearch(query);
    if (!needle) return messages;
    return messages.filter((message) => searchMatches(`${message.contact_name ?? ""} ${message.holiday_title ?? ""} ${message.language} ${message.content}`, query));
  }, [messages, query]);
  const editMessage = (message: GeneratedMessage, content: string) => {
    setMessages((current) => current.map((item) => item.sequence === message.sequence ? { ...item, content } : item));
    setDirtyIds((current) => new Set(current).add(message.sequence));
  };
  const saveMessage = async (message: GeneratedMessage) => {
    setWorkingId(message.sequence);
    try {
      await putMessage(message.sequence, { content: message.content });
      setDirtyIds((current) => withoutKey(current, message.sequence));
      toast.success("Draft saved");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Draft could not be saved");
    } finally {
      setWorkingId(null);
    }
  };
  const regenerateMessage = async (message: GeneratedMessage) => {
    setWorkingId(message.sequence);
    try {
      const response = await fetch("/api/holidays/regenerate-message", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ holiday_id: message.holiday_id, language: message.language, contact_id: message.contact_id }) });
      const body = await response.json().catch(() => ({})) as { message?: GeneratedMessage; error?: string };
      if (!response.ok || !body.message) throw new Error(body.error ?? "Message could not be regenerated");
      setMessages((current) => [body.message!, ...current]);
      toast.success(`A new draft was added for ${body.message.contact_name}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Message could not be regenerated");
    } finally {
      setWorkingId(null);
    }
  };
  const toggleSent = async (message: GeneratedMessage) => {
    const status = message.status === "sent" ? "generated" : "sent";
    setWorkingId(message.sequence);
    try {
      const body = await putMessage(message.sequence, { status });
      if (!body.status) throw new Error("Message status could not be changed");
      setMessages((current) => current.map((item) => item.sequence === message.sequence ? { ...item, status: body.status!, sent_at: body.sent_at ?? null } : item));
      toast.success(body.status === "sent" ? "Message marked as sent" : "Message returned to generated drafts");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Message status could not be changed"); }
    finally { setWorkingId(null); }
  };
  const deleteMessage = async (message: GeneratedMessage) => {
    if (!window.confirm(`Delete this saved message for ${message.contact_name || "this contact"}?`)) return;
    setWorkingId(message.sequence);
    try {
      const response = await fetch(`/api/holiday-messages/${message.sequence}`, { method: "DELETE" });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(body.error ?? "Message could not be deleted");
      setMessages((current) => current.filter((item) => item.sequence !== message.sequence));
      setDirtyIds((current) => withoutKey(current, message.sequence));
      toast.success("Saved message deleted");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Message could not be deleted");
    } finally {
      setWorkingId(null);
    }
  };
  const copyMessage = async (message: GeneratedMessage) => {
    try {
      await navigator.clipboard.writeText(message.content);
      setCopied(message.sequence);
      setTimeout(() => setCopied(null), 1500);
    } catch { toast.error("Copy failed. Select the text and copy it by hand."); }
  };

  return <Dialog open={open} onOpenChange={(next) => { if (workingId === null) onOpenChange(next); }}>
    <DialogContent className="message-history-dialog flex max-h-[calc(100dvh-1rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
      <DialogHeader className="shrink-0 border-b px-5 py-5 pr-12">
        <DialogTitle>Generated message history</DialogTitle>
        <DialogDescription>Review every generated version, including messages you manually marked as sent.</DialogDescription>
      </DialogHeader>
      <div className="message-history-body">
        <div className="message-history-toolbar"><div className="recipient-search"><Search /><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search contact, holiday, language, or message…" /></div><span>{filteredMessages.length} of {messages.length} messages</span></div>
        {!loading && filteredMessages.length > 0 && can("drafts.manage") && <RegenerateDataNotice id="history-regenerate-notice" guidance={false} />}
        {loading ? <div className="message-history-loading">Loading saved messages…</div> : filteredMessages.length ? <div className="personal-message-results history-results">{filteredMessages.map((message) => {
          const contact = contacts.find((item) => item.id === message.contact_id);
          return <article key={message.sequence}>
            <header><div><strong>{message.contact_name || contact?.name || "Deleted contact"} <span className={`message-status ${message.status}`}>{message.status === "sent" ? "Sent" : "Generated"}</span></strong><small>{message.holiday_title || message.holiday_id} · {message.language} · {message.created_at?.replace("T", " ")}</small></div><div className="message-card-actions">{can("drafts.manage") && <><Button size="sm" variant="outline" onClick={() => void toggleSent(message)} disabled={workingId === message.sequence}>{message.status === "sent" ? <Undo2 /> : <Send />}{message.status === "sent" ? "Mark unsent" : "Mark sent"}</Button><Button size="sm" variant="outline" aria-describedby="history-regenerate-notice" onClick={() => void regenerateMessage(message)} disabled={!serverConfigured || workingId === message.sequence}><RefreshCw className={workingId === message.sequence ? "animate-spin" : ""} />Regenerate</Button><Button size="sm" variant="outline" onClick={() => void saveMessage(message)} disabled={!dirtyIds.has(message.sequence) || workingId === message.sequence}><Save />{dirtyIds.has(message.sequence) ? "Save edit" : "Saved"}</Button></>}<Button size="sm" variant="outline" onClick={() => void copyMessage(message)}><Copy />{copied === message.sequence ? "Copied" : "Copy"}</Button>{can("drafts.manage") && <Button size="sm" variant="outline" className="message-delete-button" onClick={() => void deleteMessage(message)} disabled={workingId === message.sequence}><Trash2 />Delete</Button>}</div></header>
            <div className="message-contact-details"><span><Mail />{emailsOf(contact).join(", ") || "Email not recorded"}</span><span><Phone />{phonesOf(contact).join(", ") || "Phone not recorded"}</span></div>
            <label className="message-edit-label"><span>Saved draft{dirtyIds.has(message.sequence) ? " · unsaved changes" : ""}</span><Textarea readOnly={!can("drafts.manage")} value={message.content} onChange={(event) => editMessage(message, event.target.value)} aria-label={`Saved message for ${message.contact_name || contact?.name || "contact"}`} /></label>
          </article>;
        })}</div> : <div className="message-history-empty"><History /><strong>No saved messages found</strong><span>{query ? "Try a different search." : "Generated messages will appear here automatically."}</span></div>}
      </div>
      <DialogFooter className="shrink-0 border-t px-5 py-4"><Button variant="outline" onClick={() => onOpenChange(false)} disabled={workingId !== null}>Close</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
