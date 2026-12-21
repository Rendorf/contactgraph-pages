"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeft, Link2, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAuth } from "./auth-context";
import { Markdown } from "./markdown";
import { ParticipantPicker } from "./meetings-module";
import { searchMatches, searchRank } from "./search";
import { createIdea, deleteIdea, updateIdea, useIdeas, type IdeaTarget } from "./ideas-data";
import {
  IDEA_BODY_LIMIT, IDEA_TITLE_LIMIT, backlinks, cleanTitle, excerpt, insertLink, openLinkQuery, outgoingLinks, titleIndex, titleKey,
  type Idea, type OutgoingLink,
} from "./ideas-model";

export type IdeaContact = { id: string; name: string; organization?: string; labels?: string[] };
type Draft = { title: string; body: string; contact_ids: string[]; labels: string[] };
const draftOf = (idea: Idea): Draft => ({ title: idea.title, body: idea.body, contact_ids: [...idea.contact_ids], labels: [...idea.labels] });
const sameDraft = (a: Draft | null, b: Draft | null) => JSON.stringify(a) === JSON.stringify(b);
const newer = (a: Idea | undefined, b: Idea | null) => !a ? b : !b || a.id !== b.id ? a : Number(a.revision ?? 0) >= Number(b.revision ?? 0) ? a : b;

/** Links to other ideas from the text being written, and ideas that link here. Pure, so it renders in tests. */
export function IdeaLinksPanel({ outgoing, incoming, onOpen, onCreate, canCreate }: {
  outgoing: OutgoingLink[];
  incoming: Array<Pick<Idea, "id" | "title" | "body">>;
  onOpen: (id: string) => void;
  onCreate: (title: string) => void;
  canCreate: boolean;
}) {
  return <div className="idea-links">
    <div><h3>Links to</h3>{outgoing.length ? <ul>{outgoing.map((link) => <li key={link.key}>{link.targetId
      ? <button type="button" className="wikilink" onClick={() => onOpen(link.targetId!)}>{link.title}</button>
      : <span className="idea-unresolved"><span className="wikilink unresolved" title="No idea with this title yet">{link.title}</span>{canCreate && <Button type="button" size="sm" variant="outline" onClick={() => onCreate(link.title)}><Plus />Create</Button>}</span>}</li>)}</ul>
      : <p className="idea-muted">Type [[ in the text to link another idea.</p>}</div>
    <div><h3>Backlinks</h3>{incoming.length ? <ul>{incoming.map((idea) => <li key={idea.id}><button type="button" className="wikilink" onClick={() => onOpen(idea.id)}>{idea.title}</button>{excerpt(idea.body, 90) && <small>{excerpt(idea.body, 90)}</small>}</li>)}</ul>
      : <p className="idea-muted">No other idea links here yet.</p>}</div>
  </div>;
}

/** Markdown preview where [[links]] open the linked idea, or offer to create it. */
export function IdeaPreview({ body, index, onOpen, onCreate }: { body: string; index: Map<string, string>; onOpen: (id: string) => void; onCreate?: (title: string) => void }) {
  if (!body.trim()) return <p className="idea-muted">Nothing written yet.</p>;
  return <div className="hc-md idea-md"><Markdown text={body} renderWikilink={(title, shown) => {
    let key = "";
    try { key = titleKey(cleanTitle(title)); } catch { return `[[${title}]]`; }
    const target = index.get(key);
    if (target) return <button type="button" className="wikilink" onClick={() => onOpen(target)}>{shown}</button>;
    return onCreate
      ? <button type="button" className="wikilink unresolved" title="No idea with this title yet. Select to create it." onClick={() => onCreate(title)}>{shown}</button>
      : <span className="wikilink unresolved" title="No idea with this title yet">{shown}</span>;
  }} /></div>;
}

export function IdeaEditor({ target, open, contacts, onOpenChange, onNavigate, backLabel, onBack }: {
  target: IdeaTarget;
  open: boolean;
  contacts: IdeaContact[];
  onOpenChange: (open: boolean) => void;
  /** Open another idea (or a new one) in this sheet. */
  onNavigate: (target: IdeaTarget) => void;
  backLabel?: string;
  onBack?: () => void;
}) {
  const { can } = useAuth();
  const canManage = can("ideas.manage");
  const { ideas, loading, error: loadError, reload } = useIdeas(open);
  const [ideaId, setIdeaId] = useState<string | null>(target.id);
  const [saved, setSaved] = useState<Idea | null>(null);
  const current = useMemo(() => ideaId ? newer(ideas.find((idea) => idea.id === ideaId), saved) : null, [ideaId, ideas, saved]);
  const [draft, setDraft] = useState<Draft | null>(() => target.id ? null : { title: target.title ?? "", body: "", contact_ids: target.contactIds ?? [], labels: [] });
  const [baseline, setBaseline] = useState<Draft | null>(draft);
  const [mode, setMode] = useState<"write" | "preview">(target.id && !canManage ? "preview" : "write");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState("");
  const [newTag, setNewTag] = useState("");
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const [suggest, setSuggest] = useState<{ start: number; query: string; caret: number } | null>(null);
  const [active, setActive] = useState(0);
  const textarea = useRef<HTMLTextAreaElement>(null);

  // An existing idea fills the form once it has loaded.
  useEffect(() => {
    if (draft || !current) return;
    const timer = window.setTimeout(() => { setDraft(draftOf(current)); setBaseline(draftOf(current)); }, 0);
    return () => window.clearTimeout(timer);
  }, [current, draft]);

  const dirty = Boolean(draft && baseline) && !sameDraft(draft, baseline);
  useEffect(() => {
    if (!open || !dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [open, dirty]);
  const leave = (next: () => void) => { if (dirty && !saving) setPendingLeave(() => next); else next(); };

  const index = useMemo(() => titleIndex(ideas), [ideas]);
  const others = useMemo(() => ideas.filter((idea) => idea.id !== ideaId), [ideas, ideaId]);
  const outgoing = useMemo(() => draft ? outgoingLinks({ id: ideaId ?? "", body: draft.body }, index) : [], [draft, ideaId, index]);
  const incoming = useMemo(() => ideaId ? backlinks(ideas, ideaId, index) : [], [ideas, ideaId, index]);
  const tagSuggestions = useMemo(() => [...new Set([...contacts.flatMap((contact) => contact.labels ?? []), ...ideas.flatMap((idea) => idea.labels)])].sort((a, b) => a.localeCompare(b)), [contacts, ideas]);
  const titleProblem = useMemo(() => {
    if (!draft) return "";
    try { cleanTitle(draft.title); } catch (cause) { return draft.title.trim() ? (cause as Error).message : ""; }
    const key = titleKey(draft.title);
    return others.some((idea) => titleKey(idea.title) === key) ? "An idea with this title already exists." : "";
  }, [draft, others]);
  const renamed = Boolean(current && draft && draft.title.trim() && titleKey(draft.title) !== titleKey(current.title));

  const suggestions = useMemo(() => {
    if (!suggest) return [] as Array<{ title: string; isNew: boolean }>;
    const query = suggest.query.trim();
    const matches = others.filter((idea) => searchMatches(idea.title, query)).sort((a, b) => searchRank(a.title, query) - searchRank(b.title, query) || a.title.localeCompare(b.title))
      .slice(0, 8).map((idea) => ({ title: idea.title, isNew: false }));
    let fresh: string | null = null;
    try { fresh = query ? cleanTitle(query) : null; } catch { fresh = null; }
    if (fresh && !index.has(titleKey(fresh))) matches.push({ title: fresh, isNew: true });
    return matches;
  }, [suggest, others, index]);

  const update = (patch: Partial<Draft>) => setDraft((value) => value ? { ...value, ...patch } : value);
  const watchCaret = () => {
    const element = textarea.current;
    if (!element) return;
    const found = openLinkQuery(element.value, element.selectionStart);
    setSuggest(found ? { ...found, caret: element.selectionStart } : null);
    setActive(0);
  };
  const choose = (title: string) => {
    if (!draft || !suggest) return;
    const result = insertLink(draft.body, suggest.caret, suggest.start, title);
    update({ body: result.text });
    setSuggest(null);
    window.setTimeout(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(result.caret, result.caret); }, 0);
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!suggest || !suggestions.length) return;
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((value) => (value + 1) % suggestions.length); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((value) => (value - 1 + suggestions.length) % suggestions.length); }
    else if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); choose(suggestions[active].title); }
    else if (event.key === "Escape") { event.preventDefault(); setSuggest(null); }
  };
  const addTag = () => {
    const tag = newTag.replace(/\s+/g, " ").trim();
    if (!draft || !tag || draft.labels.includes(tag)) { setNewTag(""); return; }
    update({ labels: [...draft.labels, tag] });
    setNewTag("");
  };

  const save = async () => {
    if (!draft || titleProblem) return false;
    setSaving(true); setError(""); setNotice("");
    try {
      const input = { title: draft.title, body: draft.body, contact_ids: draft.contact_ids, labels: draft.labels };
      const result = current ? await updateIdea({ ...input, id: current.id, revision: current.revision }) : await createIdea(input);
      setSaved(result); setIdeaId(result.id); setDraft(draftOf(result)); setBaseline(draftOf(result)); setConflict(false);
      if (!navigator.onLine || result.pending_sync) setNotice("Saved on this device. It will sync when you are back online.");
      else toast.success(current ? "Idea saved" : "Idea created");
      return true;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "The idea could not be saved.";
      if (/changed on another device/i.test(message)) { setConflict(true); setError("This idea changed on another device."); }
      else setError(message);
      return false;
    } finally { setSaving(false); }
  };
  const keepMine = () => { setConflict(false); setError(""); setSaved(null); reload(); toast("Your text is kept. Save again to replace the other version."); };
  const useLatest = () => {
    const latest = ideas.find((idea) => idea.id === ideaId);
    if (latest) { setSaved(latest); setDraft(draftOf(latest)); setBaseline(draftOf(latest)); }
    setConflict(false); setError("");
  };
  const remove = async () => {
    if (!current) return;
    setDeleting(true);
    try { await deleteIdea(current.id); toast.success("Idea deleted"); setDeleteOpen(false); onOpenChange(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The idea could not be deleted."); setDeleteOpen(false); }
    finally { setDeleting(false); }
  };
  const go = (next: IdeaTarget) => leave(() => onNavigate({ ...next, returnTo: target.returnTo }));
  const openIdea = (id: string) => go({ id });
  const createLinked = (title: string) => go({ id: null, title });
  const missing = Boolean(ideaId && !loading && !current && !loadError);

  return <>
    <Sheet open={open} onOpenChange={(value) => value ? onOpenChange(true) : leave(() => onOpenChange(false))}>
      <SheetContent className="idea-sheet w-full gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <SheetHeader className="idea-sheet-header px-5 py-4 pr-14">
          {backLabel && onBack && <button type="button" className="idea-back" onClick={() => leave(onBack)}><ArrowLeft />Back to {backLabel}</button>}
          <SheetTitle className="text-xl tracking-[-0.02em]">{ideaId ? "Idea" : "New idea"}</SheetTitle>
          <SheetDescription>Markdown notes that link to each other and to the people they concern.</SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-7">
          {loadError ? <div role="alert" className="idea-banner error"><p>Ideas could not be loaded</p><Button size="sm" variant="outline" onClick={reload}>Try again</Button></div>
          : missing ? <div className="idea-banner"><p>This idea was deleted or is not available.</p></div>
          : !draft ? <p className="idea-muted">Loading idea…</p>
          : <div className="idea-form">
            <label className="idea-field"><span>Title</span>
              <Input value={draft.title} maxLength={IDEA_TITLE_LIMIT + 20} autoFocus={!ideaId} readOnly={!canManage} placeholder="Short title" aria-invalid={Boolean(titleProblem)} aria-describedby="idea-title-help" onChange={(event) => update({ title: event.target.value })} />
              <small id="idea-title-help" className={titleProblem ? "idea-error" : "idea-muted"}>{titleProblem || (renamed && incoming.length ? `${incoming.length} ${incoming.length === 1 ? "idea links" : "ideas link"} here. Links keep working through the old title.` : `${draft.title.trim().length}/${IDEA_TITLE_LIMIT}`)}</small>
            </label>
            <div className="idea-mode-switch" role="tablist" aria-label="Idea text">{(["write", "preview"] as const).map((value) => <button type="button" role="tab" key={value} aria-selected={mode === value} disabled={value === "write" && !canManage} onClick={() => setMode(value)}>{value === "write" ? "Write" : "Preview"}</button>)}</div>
            <div className="idea-compose" data-mode={mode}>
              {canManage && <div className="idea-write">
                <span className="idea-field-label">Body</span>
                <Textarea ref={textarea} className="idea-textarea" value={draft.body} maxLength={IDEA_BODY_LIMIT} placeholder="Write in Markdown. Type [[ to link another idea." aria-label="Idea text"
                  aria-autocomplete="list" aria-expanded={Boolean(suggest && suggestions.length)} aria-controls="idea-link-suggestions"
                  aria-activedescendant={suggest && suggestions.length ? `idea-suggestion-${active}` : undefined}
                  onChange={(event) => { update({ body: event.target.value }); window.setTimeout(watchCaret, 0); }} onKeyDown={onKey} onKeyUp={(event) => { if (!["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key)) watchCaret(); }} onClick={watchCaret} onBlur={() => window.setTimeout(() => setSuggest(null), 150)} />
                {suggest && suggestions.length > 0 && <ul id="idea-link-suggestions" className="idea-suggest" role="listbox" aria-label="Link to an idea">{suggestions.map((item, position) => <li key={`${item.isNew}-${item.title}`} id={`idea-suggestion-${position}`} role="option" aria-selected={position === active}>
                  <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => choose(item.title)}>{item.isNew ? <><Plus />Link to new idea “{item.title}”</> : <><Link2 />{item.title}</>}</button></li>)}</ul>}
                <small className="idea-muted">{draft.body.length.toLocaleString("en")}/{IDEA_BODY_LIMIT.toLocaleString("en")}</small>
              </div>}
              <div className="idea-preview"><span className="idea-field-label">Preview</span><IdeaPreview body={draft.body} index={index} onOpen={openIdea} onCreate={canManage ? createLinked : undefined} /></div>
            </div>
            <IdeaLinksPanel outgoing={outgoing} incoming={incoming} onOpen={openIdea} onCreate={createLinked} canCreate={canManage} />
            <section className="idea-section">
              {canManage ? <ParticipantPicker contacts={contacts} selected={draft.contact_ids} onChange={(ids) => update({ contact_ids: ids })} label="Attached people" emptyText="No people attached yet" />
                : <><h3>Attached people</h3><p className="idea-muted">{draft.contact_ids.map((id) => contacts.find((contact) => contact.id === id)?.name ?? "Contact unavailable").join(", ") || "No people attached yet"}</p></>}
            </section>
            <section className="idea-section">
              <h3>Tags</h3>
              <div className="idea-tags">{draft.labels.length ? draft.labels.map((label) => canManage
                ? <button type="button" key={label} className="tag-pill" onClick={() => update({ labels: draft.labels.filter((item) => item !== label) })} aria-label={`Remove ${label} tag`}>{label}<X className="size-3.5" /></button>
                : <span key={label} className="tag-pill">{label}</span>) : <p className="idea-muted">No tags yet.</p>}</div>
              {canManage && <div className="idea-tag-input"><Input list="idea-tag-options" value={newTag} onChange={(event) => setNewTag(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addTag(); } }} placeholder="Add or choose a tag" aria-label="New tag" /><Button type="button" variant="outline" onClick={addTag}><Plus />Add</Button></div>}
              <datalist id="idea-tag-options">{tagSuggestions.filter((tag) => !draft.labels.includes(tag)).map((tag) => <option key={tag} value={tag} />)}</datalist>
            </section>
          </div>}
        </div>
        {(error || notice) && <div role={error ? "alert" : "status"} className={`idea-banner footer ${error ? "error" : ""}`}><p>{error || notice}</p>{conflict && <div className="idea-banner-actions"><Button size="sm" variant="outline" onClick={keepMine}>Keep my version</Button><Button size="sm" variant="outline" onClick={useLatest}>Use the latest version</Button></div>}</div>}
        <div className="idea-footer flex gap-3 px-5 py-4 sm:px-7">
          {canManage ? <>
            {current && <Button variant="outline" className="h-11 idea-delete" onClick={() => setDeleteOpen(true)} disabled={saving}><Trash2 /><span className="hidden sm:inline">Delete</span></Button>}
            <Button className="h-11 flex-1" onClick={() => void save()} disabled={!draft || !draft.title.trim() || Boolean(titleProblem) || saving || conflict || (Boolean(current) && !dirty)}>{saving ? "Saving…" : current ? "Save changes" : "Save"}</Button>
          </> : <p className="idea-muted flex-1 self-center">Read-only: your role can view ideas but not change them</p>}
          <Button className="h-11" variant="outline" onClick={() => leave(() => onOpenChange(false))}>{canManage ? "Cancel" : "Close"}</Button>
        </div>
      </SheetContent>
    </Sheet>
    <AlertDialog open={pendingLeave !== null} onOpenChange={(value) => { if (!value && !saving) setPendingLeave(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Save your changes?</AlertDialogTitle><AlertDialogDescription>{`Your edits to “${draft?.title.trim() || "this idea"}” are not saved.`} Save them, discard them, or keep editing.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="h-11" disabled={saving}>Keep editing</AlertDialogCancel>
          <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={() => { const next = pendingLeave; setPendingLeave(null); next?.(); }}>Discard</Button>
          {canManage && <AlertDialogAction className="h-11" disabled={saving || !draft?.title.trim() || Boolean(titleProblem)} onClick={(event) => { event.preventDefault(); const next = pendingLeave; setPendingLeave(null); void save().then((ok) => { if (ok) next?.(); }); }}>{saving ? "Saving…" : "Save"}</AlertDialogAction>}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>Delete “{current?.title}”?</AlertDialogTitle><AlertDialogDescription>This removes the idea and its links to people and tags. Other ideas that link to it will show the link as unresolved.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel disabled={deleting}>Keep idea</AlertDialogCancel><AlertDialogAction variant="destructive" disabled={deleting} onClick={(event) => { event.preventDefault(); void remove(); }}>{deleting ? "Deleting…" : "Delete idea"}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
