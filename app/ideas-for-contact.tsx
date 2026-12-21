"use client";

import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "./auth-context";
import { useIdeas, type IdeaTarget } from "./ideas-data";
import { excerpt } from "./ideas-model";

/** The Ideas section of a person's card. Opening an idea closes the card first (one layer at a time). */
export function ContactIdeas({ contactId, contactName, onOpen }: { contactId: string; contactName: string; onOpen: (target: IdeaTarget) => void }) {
  const { can } = useAuth();
  const { ideas, loading, error, reload } = useIdeas(true);
  const mine = ideas.filter((idea) => idea.contact_ids.includes(contactId)).sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")));
  const name = contactName.trim() || "this person";
  return <div className="contact-ideas">
    {loading ? <p className="idea-muted">Loading ideas…</p>
    : error ? <div role="alert" className="idea-banner error"><p>Ideas could not be loaded</p><Button size="sm" variant="outline" onClick={reload}>Try again</Button></div>
    : mine.length ? <ul className="idea-list compact">{mine.slice(0, 20).map((idea) => <li key={idea.id}><button type="button" className="idea-row" onClick={() => onOpen({ id: idea.id })}><strong>{idea.title}</strong>{excerpt(idea.body, 90) && <p>{excerpt(idea.body, 90)}</p>}</button></li>)}</ul>
    : <p className="idea-muted">No ideas about {name} yet.</p>}
    {mine.length > 20 && <p className="idea-muted">{mine.length - 20} more in Ideas.</p>}
    {can("ideas.manage") && <Button type="button" size="sm" variant="outline" onClick={() => onOpen({ id: null, contactIds: [contactId] })}><Plus />New idea about {name}</Button>}
  </div>;
}

/** "Ideas: n" on the profile tab; selecting it shows the Ideas section. */
export function ContactIdeasCount({ contactId, onShow }: { contactId: string; onShow: () => void }) {
  const { ideas, loading } = useIdeas(true);
  const count = ideas.filter((idea) => idea.contact_ids.includes(contactId)).length;
  if (loading) return <>…</>;
  return <button type="button" className="wikilink" onClick={onShow}>{count === 0 ? "None yet" : `${count} ${count === 1 ? "idea" : "ideas"}`}</button>;
}
