"use client";

import { useMemo, useState } from "react";
import { Lightbulb, Plus, Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useAuth } from "./auth-context";
import { searchMatches } from "./search";
import { IdeaEditor, type IdeaContact } from "./idea-editor";
import { useIdeas, type IdeaTarget } from "./ideas-data";
import { duplicateTitleKeys, excerpt, ideasForTag, titleKey, type Idea } from "./ideas-model";

const relative = (value?: string) => {
  const time = value ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return "";
  const days = Math.floor((Date.now() - time) / 86_400_000);
  return days <= 0 ? "edited today" : days === 1 ? "edited yesterday" : days < 30 ? `edited ${days} d ago` : `edited ${new Date(time).toLocaleDateString()}`;
};
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One row per idea; presentational so it renders in tests. Idea text never feeds the contact search. */
export function IdeaListView({ ideas, duplicates, onOpen }: { ideas: Idea[]; duplicates: Set<string>; onOpen: (id: string) => void }) {
  return <ul className="idea-list">{ideas.map((idea) => <li key={idea.id}>
    <button type="button" className="idea-row" onClick={() => onOpen(idea.id)} aria-label={`Open idea ${idea.title}`}>
      <strong>{idea.title}</strong>
      <small>{[plural(idea.contact_ids.length, "person", "people"), plural(idea.labels.length, "tag", "tags"), relative(idea.updated_at)].filter(Boolean).join(" · ")}{idea.pending_sync ? " · Waiting to sync" : ""}{duplicates.has(titleKey(idea.title)) ? " · Same title as another idea" : ""}</small>
      {excerpt(idea.body) && <p>{excerpt(idea.body)}</p>}
    </button>
  </li>)}</ul>;
}

export function IdeasEmpty({ canCreate, onCreate }: { canCreate: boolean; onCreate: () => void }) {
  return <div className="idea-empty"><Lightbulb /><h2>No ideas yet</h2><p>Write the first one. Link ideas with [[double brackets]] and attach the people they concern.</p>{canCreate && <Button onClick={onCreate}><Plus />New idea</Button>}</div>;
}

export function IdeasModule({ contacts }: { contacts: IdeaContact[] }) {
  const { can } = useAuth();
  const canManage = can("ideas.manage");
  const { ideas, loading, error, reload } = useIdeas(true);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [target, setTarget] = useState<IdeaTarget | null>(null);
  const [visible, setVisible] = useState(80);
  const duplicates = useMemo(() => duplicateTitleKeys(ideas), [ideas]);
  const tags = useMemo(() => {
    const attached = new Set(ideas.flatMap((idea) => idea.contact_ids));
    return [...new Set([...ideas.flatMap((idea) => idea.labels), ...contacts.filter((contact) => attached.has(contact.id)).flatMap((contact) => contact.labels ?? [])])].sort((a, b) => a.localeCompare(b));
  }, [ideas, contacts]);
  const sorted = useMemo(() => [...ideas].sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")) || a.title.localeCompare(b.title)), [ideas]);
  const matching = useMemo(() => query.trim() ? sorted.filter((idea) => searchMatches(`${idea.title} ${idea.labels.join(" ")} ${idea.body}`, query)) : sorted, [sorted, query]);
  const grouped = useMemo(() => tag ? ideasForTag(matching, tag, contacts) : null, [matching, tag, contacts]);
  const open = (id: string | null) => setTarget({ id });

  return <section className="ideas-module">
    <div className="module-heading"><div><p className="eyebrow">Thinking</p><h1 className="module-title">Ideas</h1><p className="module-subtitle">Markdown notes that link to each other and to the people they concern.</p></div>
      {canManage && <Button className="ideas-new" onClick={() => open(null)}><Plus />New idea</Button>}</div>
    <div className="ideas-toolbar">
      <div className="ideas-search"><Search /><Input value={query} onChange={(event) => { setQuery(event.target.value); setVisible(80); }} placeholder="Search ideas" aria-label="Search ideas" />{query && <button type="button" onClick={() => setQuery("")} aria-label="Clear search"><X /></button>}</div>
      {tags.length > 0 && <NativeSelect aria-label="Filter by tag" value={tag} onChange={(event) => setTag(event.target.value)}><NativeSelectOption value="">All tags</NativeSelectOption>{tags.map((item) => <NativeSelectOption key={item} value={item}>{item}</NativeSelectOption>)}</NativeSelect>}
    </div>
    {loading ? <div className="idea-list">{Array.from({ length: 6 }).map((_, item) => <div key={item} className="idea-skeleton animate-pulse" />)}</div>
    : error ? <div className="idea-banner error" role="alert"><p>Ideas could not be loaded</p><Button size="sm" variant="outline" onClick={reload}>Try again</Button></div>
    : !ideas.length ? <IdeasEmpty canCreate={canManage} onCreate={() => open(null)} />
    : grouped ? <div className="idea-groups">
      <section><h2>Tagged directly</h2>{grouped.direct.length ? <IdeaListView ideas={grouped.direct} duplicates={duplicates} onOpen={open} /> : <p className="idea-muted">No idea carries this tag.</p>}</section>
      <section><h2>Via people with this tag</h2>{grouped.viaPeople.length ? <IdeaListView ideas={grouped.viaPeople} duplicates={duplicates} onOpen={open} /> : <p className="idea-muted">No idea is attached to people with this tag.</p>}</section>
    </div>
    : !matching.length ? <p className="idea-muted ideas-none">No ideas match this search.</p>
    : <><IdeaListView ideas={matching.slice(0, visible)} duplicates={duplicates} onOpen={open} />{visible < matching.length && <div className="mt-5 flex justify-center"><Button variant="outline" onClick={() => setVisible((value) => value + 80)}>Show more</Button></div>}</>}
    {canManage && <Button className="ideas-new-mobile" onClick={() => open(null)} aria-label="New idea"><Plus />New idea</Button>}
    {target && <IdeaEditor key={JSON.stringify(target)} target={target} open contacts={contacts} onOpenChange={(value) => { if (!value) setTarget(null); }} onNavigate={setTarget} />}
  </section>;
}
