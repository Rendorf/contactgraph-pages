import { Fragment, type ReactNode } from "react";

/** Renders a [[wikilink]]: `title` is the target, `shown` the visible text, `raw` the original token. */
export type WikilinkRenderer = (title: string, shown: string, raw: string) => ReactNode;

/* Minimal, safe Markdown (no HTML injection): code fences, inline code, bold, italics, links, lists, headings. Shared by Hermes chat and ideas. */
function inline(text: string, keyBase: string, renderWikilink?: WikilinkRenderer): ReactNode[] {
  const nodes: ReactNode[] = [];
  const base = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|(\*[^*\n]+\*|_[^_\n]+_)/;
  // [[Title]] and [[Title|shown text]] are links only where the caller renders them (ideas, B-115).
  const pattern = new RegExp(`${base.source}${renderWikilink ? String.raw`|(\[\[[^[\]|\n]+(?:\|[^[\]\n]+)?\]\])` : ""}`, "g");
  let last = 0; let index = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) nodes.push(text.slice(last, at));
    const token = match[0]; const key = `${keyBase}-${index++}`;
    if (match[6] && renderWikilink) { const [title, shown] = token.slice(2, -2).split("|"); nodes.push(<Fragment key={key}>{renderWikilink(title.trim(), (shown ?? title).trim(), token)}</Fragment>); }
    else if (match[1]) nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    else if (match[2]) nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    else if (match[3]) { const split = token.indexOf("]("); nodes.push(<a key={key} href={token.slice(split + 2, -1)} target="_blank" rel="noreferrer noopener">{token.slice(1, split)}</a>); }
    else if (match[4]) nodes.push(<a key={key} href={token} target="_blank" rel="noreferrer noopener">{token}</a>);
    else nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    last = at + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function Markdown({ text, renderWikilink }: { text: string; renderWikilink?: WikilinkRenderer }) {
  const blocks: ReactNode[] = [];
  const parts = text.split(/```/);
  parts.forEach((part, partIndex) => {
    if (partIndex % 2 === 1) {
      const newline = part.indexOf("\n");
      const code = newline >= 0 && /^[\w+-]*$/.test(part.slice(0, newline).trim()) ? part.slice(newline + 1) : part;
      blocks.push(<pre key={`c${partIndex}`}><code>{code.replace(/\n$/, "")}</code></pre>);
      return;
    }
    const lines = part.split("\n");
    let list: { ordered: boolean; items: string[] } | null = null;
    let paragraph: string[] = [];
    const flushParagraph = () => {
      if (!paragraph.length) return;
      const key = `p${partIndex}-${blocks.length}`;
      blocks.push(<p key={key}>{paragraph.map((line, i) => <Fragment key={i}>{i > 0 && <br />}{inline(line, `${key}-${i}`, renderWikilink)}</Fragment>)}</p>);
      paragraph = [];
    };
    const flushList = () => {
      if (!list) return;
      const key = `l${partIndex}-${blocks.length}`;
      const items = list.items.map((item, i) => <li key={i}>{inline(item, `${key}-${i}`, renderWikilink)}</li>);
      blocks.push(list.ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
      list = null;
    };
    for (const line of lines) {
      const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
      const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
      if (bullet || numbered) {
        flushParagraph();
        const ordered = Boolean(numbered);
        if (list && list.ordered !== ordered) flushList();
        if (!list) list = { ordered, items: [] };
        list.items.push((bullet ?? numbered)![1]);
      } else if (heading) {
        flushParagraph(); flushList();
        blocks.push(<p key={`h${partIndex}-${blocks.length}`} className="hc-heading">{inline(heading[1], `h${partIndex}-${blocks.length}`, renderWikilink)}</p>);
      } else if (!line.trim()) {
        flushParagraph(); flushList();
      } else {
        flushList(); paragraph.push(line);
      }
    }
    flushParagraph(); flushList();
  });
  return <>{blocks}</>;
}
