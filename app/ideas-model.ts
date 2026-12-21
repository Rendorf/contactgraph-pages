/* Ideas (B-115, ADR-0013): short Markdown notes attached to people and tags and linked to
   each other with [[wikilinks]]. Pure functions only, shared by the UI, the Firebase adapter
   and the tests. scripts/ideas.py mirrors the validation and the title key (B-115-2). */

export const IDEA_TITLE_LIMIT = 120;
export const IDEA_BODY_LIMIT = 20_000;
export const IDEA_CONTACT_LIMIT = 50;
export const IDEA_LABEL_LIMIT = 20;
export const IDEA_LABEL_LENGTH = 200;
export const IDEA_ALIAS_LIMIT = 10;
export const IDEA_ID = /^idea-[0-9a-f]{20}$/;
const CONTACT_ID = /^[A-Za-z0-9_-]{1,200}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Characters that carry meaning inside an Obsidian link ([[Title#heading|alias]], ^block) or break one.
const TITLE_FORBIDDEN = /[[\]|#^\\\u0000-\u001f\u007f]/;

export type Idea = {
  id: string;
  title: string;
  body: string;
  contact_ids: string[];
  labels: string[];
  aliases: string[];
  created_on: string;
  revision?: number;
  updated_at?: string;
  updated_by?: string;
  pending_sync?: boolean;
};
export type IdeaInput = Partial<Pick<Idea, "title" | "body" | "contact_ids" | "labels" | "aliases">>;
export type WikiLink = { title: string; alias: string; key: string; start: number; end: number };

const collapse = (value: string) => value.normalize("NFC").replace(/\s+/g, " ").trim();
/** Code-point order, so Python's sorted() gives the same result. */
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Case- and whitespace-insensitive identity of a title. Not the search fold: "Səs" and "Ses" stay distinct. */
export const titleKey = (title: string) => collapse(title).toLowerCase();

export function cleanTitle(value: unknown): string {
  if (typeof value !== "string") throw new Error("Enter a title.");
  const title = collapse(value);
  if (!title) throw new Error("Enter a title.");
  if (title.length > IDEA_TITLE_LIMIT) throw new Error(`Keep the title under ${IDEA_TITLE_LIMIT} characters.`);
  if (TITLE_FORBIDDEN.test(title)) throw new Error("A title cannot contain [ ] | # ^ or \\.");
  return title;
}

export function cleanBody(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.includes("\u0000")) throw new Error("Invalid idea text.");
  const body = value.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  if (body.length > IDEA_BODY_LIMIT) throw new Error(`Ideas are limited to ${IDEA_BODY_LIMIT.toLocaleString("en")} characters.`);
  return body;
}

function cleanContactIds(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string" || !CONTACT_ID.test(id))) throw new Error("Invalid people on this idea.");
  const ids = [...new Set(value as string[])].sort(byCodePoint);
  if (ids.length > IDEA_CONTACT_LIMIT) throw new Error(`Attach at most ${IDEA_CONTACT_LIMIT} people to one idea.`);
  return ids;
}

function cleanLabels(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((label) => typeof label !== "string")) throw new Error("Invalid tags on this idea.");
  const labels = [...new Set((value as string[]).map(collapse).filter(Boolean))].sort(byCodePoint);
  if (labels.some((label) => label.length > IDEA_LABEL_LENGTH)) throw new Error(`Tags are limited to ${IDEA_LABEL_LENGTH} characters.`);
  if (labels.length > IDEA_LABEL_LIMIT) throw new Error(`Use at most ${IDEA_LABEL_LIMIT} tags on one idea.`);
  return labels;
}

function cleanAliases(value: unknown, title: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("Invalid former titles.");
  const seen = new Set([titleKey(title)]);
  const aliases: string[] = [];
  for (const item of value) {
    const alias = cleanTitle(item);
    if (seen.has(titleKey(alias))) continue;
    seen.add(titleKey(alias));
    aliases.push(alias);
  }
  // Keep the most recent former titles when a long rename history overflows.
  return aliases.slice(-IDEA_ALIAS_LIMIT).sort(byCodePoint);
}

/** Check a stored or incoming idea and return it in stored form (system fields are kept as given). */
export function validateIdea(item: unknown): Idea {
  if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid idea.");
  const value = item as Record<string, unknown>;
  if (typeof value.id !== "string" || !IDEA_ID.test(value.id)) throw new Error("Invalid idea ID.");
  if (typeof value.created_on !== "string" || !DAY.test(value.created_on)) throw new Error("Invalid idea date.");
  const title = cleanTitle(value.title);
  const idea: Idea = {
    id: value.id, title, body: cleanBody(value.body), contact_ids: cleanContactIds(value.contact_ids),
    labels: cleanLabels(value.labels), aliases: cleanAliases(value.aliases, title), created_on: value.created_on,
  };
  for (const key of ["revision", "updated_at", "updated_by"] as const) if (value[key] !== undefined) (idea as Record<string, unknown>)[key] = value[key];
  return idea;
}

/** Former titles after a rename: the old title joins the aliases so [[Old title]] links keep resolving. */
export function renamedAliases(previous: Pick<Idea, "title" | "aliases">, nextTitle: string): string[] {
  const aliases = [...(previous.aliases ?? [])];
  if (titleKey(previous.title) !== titleKey(nextTitle)) aliases.push(previous.title);
  return aliases.filter((alias) => titleKey(alias) !== titleKey(nextTitle));
}

export function newIdeaId(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)) {
  return "idea-" + [...random(new Uint8Array(10))].map((value) => value.toString(16).padStart(2, "0")).join("");
}

/** Positions of inline and fenced code, where [[ ]] is literal text. */
function codeMask(body: string) {
  const masked = body.replace(/```[\s\S]*?(?:```|$)/g, (block) => " ".repeat(block.length));
  return masked.replace(/`[^`\n]+`/g, (code) => " ".repeat(code.length));
}

const LINK = /\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g;

/** Every [[Title]] or [[Title|shown text]] outside code, in order of appearance. Invalid titles stay plain text. */
export function parseWikilinks(body: string): WikiLink[] {
  const masked = codeMask(body);
  const links: WikiLink[] = [];
  for (const match of masked.matchAll(LINK)) {
    let title: string;
    try { title = cleanTitle(match[1]); } catch { continue; }
    const alias = match[2] ? collapse(match[2]) : "";
    const start = match.index ?? 0;
    links.push({ title, alias, key: titleKey(title), start, end: start + match[0].length });
  }
  return links;
}

/** Map from title key to idea ID: titles first, then former titles. Ties go to the oldest idea, then the smallest ID. */
export function titleIndex(ideas: Array<Pick<Idea, "id" | "title" | "aliases" | "created_on">>) {
  const ordered = [...ideas].sort((a, b) => byCodePoint(a.created_on, b.created_on) || byCodePoint(a.id, b.id));
  const index = new Map<string, string>();
  for (const idea of ordered) if (!index.has(titleKey(idea.title))) index.set(titleKey(idea.title), idea.id);
  for (const idea of ordered) for (const alias of idea.aliases ?? []) if (!index.has(titleKey(alias))) index.set(titleKey(alias), idea.id);
  return index;
}

/** Title keys used by more than one idea (possible after two devices create the same title before a sync). */
export function duplicateTitleKeys(ideas: Array<Pick<Idea, "title">>) {
  const counts = new Map<string, number>();
  for (const idea of ideas) counts.set(titleKey(idea.title), (counts.get(titleKey(idea.title)) ?? 0) + 1);
  return new Set([...counts].filter(([, count]) => count > 1).map(([key]) => key));
}

export type OutgoingLink = { title: string; key: string; targetId: string | null };

/** Distinct links from one idea, resolved against all ideas. A link to the idea itself is ignored. */
export function outgoingLinks(idea: Pick<Idea, "id" | "body">, index: Map<string, string>): OutgoingLink[] {
  const seen = new Set<string>();
  const links: OutgoingLink[] = [];
  for (const link of parseWikilinks(idea.body)) {
    if (seen.has(link.key)) continue;
    seen.add(link.key);
    const targetId = index.get(link.key) ?? null;
    if (targetId === idea.id) continue;
    links.push({ title: link.title, key: link.key, targetId });
  }
  return links;
}

/** Ideas whose text links to `id`, by its title or a former title. */
export function backlinks<T extends Pick<Idea, "id" | "body">>(ideas: T[], id: string, index: Map<string, string>): T[] {
  return ideas.filter((other) => other.id !== id && parseWikilinks(other.body).some((link) => index.get(link.key) === id));
}

/** Count of ideas linking to `id`; shown before a rename. */
export const backlinkCount = (ideas: Array<Pick<Idea, "id" | "body">>, id: string, index: Map<string, string>) => backlinks(ideas, id, index).length;

/** Up to three words and 18 characters, for graph clouds and compact chips. */
export function shortTitle(title: string) {
  const words = collapse(title).split(" ").slice(0, 3).join(" ");
  return words.length > 18 ? `${words.slice(0, 17).trimEnd()}…` : words !== collapse(title) ? `${words}…` : words;
}

/** First line of readable text without Markdown markers or link brackets. */
export function excerpt(body: string, limit = 140) {
  const text = body
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .split("\n").map((line) => line.replace(/^\s*(?:#{1,6}|[-*•]|\d+[.)])\s+/, "").trim()).filter(Boolean).join(" ")
    .replace(/\[\[([^[\]|\n]+?)(?:\|([^[\]\n]+?))?\]\]/g, (_match, title: string, alias?: string) => alias || title)
    .replace(/[`*_]/g, "").replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

/** For the tag filter: ideas tagged directly, and ideas reached through people who carry the tag. */
export function ideasForTag<T extends Pick<Idea, "labels" | "contact_ids">>(ideas: T[], tag: string, contacts: Array<{ id: string; labels?: string[] }>) {
  const people = new Set(contacts.filter((contact) => contact.labels?.includes(tag)).map((contact) => contact.id));
  const direct = ideas.filter((idea) => idea.labels.includes(tag));
  const viaPeople = ideas.filter((idea) => !idea.labels.includes(tag) && idea.contact_ids.some((id) => people.has(id)));
  return { direct, viaPeople };
}

/** The `[[query` being typed before the caret, if any, for link suggestions. */
export function openLinkQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("[[");
  if (start < 0) return null;
  const query = before.slice(start + 2);
  if (/[\]\n|]/.test(query) || query.length > IDEA_TITLE_LIMIT) return null;
  if (codeMask(text).slice(start, start + 2) !== "[[") return null;
  return { start, query };
}

/** Replace the open `[[query` with a finished link and return the new text and caret. */
export function insertLink(text: string, caret: number, start: number, title: string) {
  const after = text.slice(caret);
  const closing = after.startsWith("]]") ? 2 : 0;
  const link = `[[${title}]]`;
  return { text: text.slice(0, start) + link + after.slice(closing), caret: start + link.length };
}
