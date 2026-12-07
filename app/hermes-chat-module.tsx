"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, Bot, Check, Loader2, MessageCirclePlus, Pencil, SendHorizontal, Square, Trash2, Wrench, X } from "lucide-react";
import { toast } from "sonner";

/* Private chat with the owner's Hermes "personal" profile. Telegram-style: chat list + conversation.
   The server bridge (scripts/hermes-chat.mjs) holds the Hermes key and limits this to the Owner. */

type Session = { id: string; title: string; preview: string; started_at: number | string | null; last_active: number | string | null; message_count: number };
type ChatMessage = { key: string; role: "user" | "assistant" | "notice"; content: string; time: number; tools?: string[]; streaming?: boolean; failed?: boolean };

const API = "/api/hermes-chat/sessions";
const LAST_CHAT = "contactgraph:hermes-chat";
const errorText = (error: unknown) => error instanceof Error ? error.message : "Something went wrong.";
const classes = (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" ");

/** Hermes stores times as unix seconds; tolerate ISO strings and milliseconds too. */
function toMillis(value: number | string | null | undefined): number {
  if (value == null || value === "") return 0;
  if (typeof value === "number") return value < 1e12 ? value * 1000 : value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
const clock = (time: number) => new Date(time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
function listTime(time: number) {
  if (!time) return "";
  const now = Date.now();
  if (sameDay(time, now)) return clock(time);
  if (now - time < 6 * 86_400_000) return new Date(time).toLocaleDateString([], { weekday: "short" });
  return new Date(time).toLocaleDateString([], { day: "numeric", month: "short" });
}
function dayLabel(time: number) {
  const now = Date.now();
  if (sameDay(time, now)) return "Today";
  if (sameDay(time, now - 86_400_000)) return "Yesterday";
  return new Date(time).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long", year: new Date(time).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
const titleFor = (session: Session) => session.title?.trim() || session.preview?.trim().slice(0, 48) || "New chat";

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...init, headers: { ...(init?.body ? { "content-type": "application/json" } : {}), ...init?.headers } });
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || "Hermes chat is unavailable.");
  return body;
}

/* --- Minimal, safe Markdown (no HTML injection): code fences, inline code, bold, italics, links, lists, headings. --- */
function inline(text: string, keyBase: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|(\*[^*\n]+\*|_[^_\n]+_)/g;
  let last = 0; let index = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) nodes.push(text.slice(last, at));
    const token = match[0]; const key = `${keyBase}-${index++}`;
    if (match[1]) nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    else if (match[2]) nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    else if (match[3]) { const split = token.indexOf("]("); nodes.push(<a key={key} href={token.slice(split + 2, -1)} target="_blank" rel="noreferrer noopener">{token.slice(1, split)}</a>); }
    else if (match[4]) nodes.push(<a key={key} href={token} target="_blank" rel="noreferrer noopener">{token}</a>);
    else nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    last = at + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function Markdown({ text }: { text: string }) {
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
      blocks.push(<p key={key}>{paragraph.map((line, i) => <Fragment key={i}>{i > 0 && <br />}{inline(line, `${key}-${i}`)}</Fragment>)}</p>);
      paragraph = [];
    };
    const flushList = () => {
      if (!list) return;
      const key = `l${partIndex}-${blocks.length}`;
      const items = list.items.map((item, i) => <li key={i}>{inline(item, `${key}-${i}`)}</li>);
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
        blocks.push(<p key={`h${partIndex}-${blocks.length}`} className="hc-heading">{inline(heading[1], `h${partIndex}-${blocks.length}`)}</p>);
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

/* --- Streaming: Hermes SSE frames ("event: x\ndata: {json}\n\n") read from a POST response. --- */
async function readEvents(response: Response, onEvent: (name: string, data: Record<string, unknown>) => void) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
      let name = "message"; const data: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) name = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      }
      if (!data.length) continue;
      try { onEvent(name, JSON.parse(data.join("\n"))); } catch { /* ignore malformed frames */ }
    }
  }
}

export function HermesChatModule() {
  return <HermesChat />;
}

function HermesChat() {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [listError, setListError] = useState("");
  const [activeId, setActiveId] = useState<string>("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [status, setStatus] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [composeOpen, setComposeOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const stickToBottom = useRef(true);
  // A chat created by the first send has no history yet; loading it would race the live reply.
  const freshSession = useRef("");

  const active = useMemo(() => sessions?.find((session) => session.id === activeId) ?? null, [sessions, activeId]);

  const loadSessions = useCallback(async () => {
    const body = await api<{ sessions: Session[] }>(API);
    const sorted = [...body.sessions].sort((a, b) => toMillis(b.last_active) - toMillis(a.last_active));
    setSessions(sorted); setListError("");
    return sorted;
  }, []);

  const historyRequest = useRef(0);
  /** Switch to a chat ("" = none) and load its history, unless it was just created by this tab. */
  const openChat = useCallback((id: string) => {
    setConfirmDelete(false); setRenaming(null); setActiveId(id);
    const request = ++historyRequest.current;
    try { if (id) localStorage.setItem(LAST_CHAT, id); } catch { /* storage unavailable */ }
    if (!id || freshSession.current === id) { freshSession.current = ""; if (!id) setMessages([]); return; }
    setMessages([]); setLoadingMessages(true); stickToBottom.current = true;
    api<{ messages: Array<{ id: string | number | null; role: "user" | "assistant"; content: string; timestamp: number | string | null }> }>(`${API}/${encodeURIComponent(id)}/messages`)
      .then((body) => { if (request === historyRequest.current) setMessages(body.messages.map((message, index) => ({ key: `h${message.id ?? index}`, role: message.role, content: message.content, time: toMillis(message.timestamp) || Date.now() }))); })
      .catch((error) => { if (request === historyRequest.current) toast.error(errorText(error)); })
      .finally(() => { if (request === historyRequest.current) setLoadingMessages(false); });
  }, []);

  useEffect(() => {
    let alive = true;
    const initial = window.setTimeout(() => void loadSessions().then((list) => {
      if (!alive) return;
      let remembered = "";
      try { remembered = localStorage.getItem(LAST_CHAT) ?? ""; } catch { /* storage unavailable */ }
      // On wide screens reopen the last chat; on phones start at the chat list like Telegram.
      if (remembered && list.some((session) => session.id === remembered) && window.matchMedia("(min-width: 760px)").matches) openChat(remembered);
    }).catch((error) => { if (alive) setListError(errorText(error)); }), 0);
    return () => { alive = false; window.clearTimeout(initial); abortRef.current?.abort(); };
  }, [loadSessions, openChat]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  }, [draft]);

  const createSession = useCallback(async () => {
    const body = await api<{ session: Session }>(API, { method: "POST", body: JSON.stringify({}) });
    setSessions((current) => [body.session, ...(current ?? [])]);
    freshSession.current = body.session.id;
    openChat(body.session.id);
    return body.session.id;
  }, [openChat]);

  const send = useCallback(async () => {
    const text = draft.trim();
    if (!text || streaming) return;
    let sessionId = activeId;
    try { if (!sessionId) sessionId = await createSession(); }
    catch (error) { toast.error(errorText(error)); return; }
    const now = Date.now();
    const replyKey = `r${now}`;
    setDraft(""); stickToBottom.current = true;
    setMessages((current) => [...current, { key: `u${now}`, role: "user", content: text, time: now }, { key: replyKey, role: "assistant", content: "", time: now, tools: [], streaming: true }]);
    setStreaming(true); setStatus("typing…");
    const update = (change: (message: ChatMessage) => ChatMessage) => setMessages((current) => current.map((message) => message.key === replyKey ? change(message) : message));
    const controller = new AbortController();
    abortRef.current = controller;
    let failed = "";
    try {
      const response = await fetch(`${API}/${encodeURIComponent(sessionId)}/stream`, {
        method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify({ message: text }), signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || "Hermes could not reply.");
      }
      await readEvents(response, (name, data) => {
        if (name === "assistant.delta" && typeof data.delta === "string") { setStatus("typing…"); update((message) => ({ ...message, content: message.content + data.delta })); }
        else if (name === "tool.progress" && typeof data.tool_name === "string" && data.tool_name !== "_thinking") {
          const tool = data.tool_name;
          setStatus(`using ${tool.replace(/_/g, " ")}…`);
          update((message) => ({ ...message, tools: message.tools?.includes(tool) ? message.tools : [...(message.tools ?? []), tool] }));
        } else if (name === "tool.progress") setStatus("thinking…");
        else if (name === "assistant.completed" && typeof data.content === "string" && data.content) update((message) => ({ ...message, content: data.content as string }));
        else if (name === "approval.request") setMessages((current) => [...current, { key: `n${Date.now()}`, role: "notice", content: "Hermes is waiting for approval to run a command. Approve it from Telegram or the Hermes dashboard.", time: Date.now() }]);
        else if (name === "error") failed = typeof data.message === "string" ? data.message : "Hermes reported an error.";
      });
    } catch (error) {
      if (!controller.signal.aborted) failed = errorText(error);
    } finally {
      abortRef.current = null;
      update((message) => ({ ...message, streaming: false, failed: Boolean(failed) && !message.content,
        content: message.content || (failed ? failed : controller.signal.aborted ? "Stopped." : "(no reply)") }));
      if (failed) toast.error(failed);
      setStreaming(false); setStatus("");
      loadSessions().catch(() => undefined);
      inputRef.current?.focus();
    }
  }, [draft, streaming, activeId, createSession, loadSessions]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
  };

  const saveTitle = async () => {
    if (!active || renaming === null) return;
    const title = renaming.trim();
    setRenaming(null);
    if (title === active.title) return;
    try {
      await api(`${API}/${encodeURIComponent(active.id)}`, { method: "PATCH", body: JSON.stringify({ title }) });
      setSessions((current) => current?.map((session) => session.id === active.id ? { ...session, title } : session) ?? current);
    } catch (error) { toast.error(errorText(error)); }
  };

  const deleteChat = async () => {
    if (!active) return;
    try {
      await api(`${API}/${encodeURIComponent(active.id)}`, { method: "DELETE" });
      setSessions((current) => current?.filter((session) => session.id !== active.id) ?? current);
      openChat(""); toast.success("Chat deleted.");
    } catch (error) { toast.error(errorText(error)); }
  };

  const newChat = () => { if (!streaming) { openChat(""); setComposeOpen(true); window.setTimeout(() => inputRef.current?.focus(), 0); } };
  const backToList = () => { if (!streaming) { openChat(""); setDraft(""); setComposeOpen(false); } };
  // Phones show one pane at a time (list or chat), like Telegram; wider screens show both.
  const showConversation = Boolean(activeId) || composeOpen;

  return <section className={classes("hermes-chat", showConversation && "hc-open")}>
    <aside className="hc-list" aria-label="Chats">
      <header className="hc-list-head">
        <div><p className="eyebrow">Private</p><h1>Hermes</h1></div>
        <button type="button" className="hc-icon-button" onClick={newChat} disabled={streaming} aria-label="New chat" title="New chat"><MessageCirclePlus /></button>
      </header>
      {listError ? <p className="hc-empty">{listError}</p> : sessions === null ? <p className="hc-empty"><Loader2 className="hc-spin" /> Loading chats…</p> : sessions.length === 0 ? <p className="hc-empty">No chats yet. Say hello to start one.</p> :
        <ul>{sessions.map((session) => <li key={session.id}>
          <button type="button" className={classes("hc-row", session.id === activeId && "active")} onClick={() => { if (!streaming && session.id !== activeId) openChat(session.id); }} disabled={streaming && session.id !== activeId}>
            <span className="hc-avatar" aria-hidden="true"><Bot /></span>
            <span className="hc-row-text"><span className="hc-row-top"><strong>{titleFor(session)}</strong><time>{listTime(toMillis(session.last_active))}</time></span><small>{session.preview || "No messages yet"}</small></span>
          </button>
        </li>)}</ul>}
      <button type="button" className="hc-list-compose" onClick={newChat} disabled={streaming}><MessageCirclePlus /> New chat</button>
    </aside>

    <div className="hc-chat" aria-label="Conversation">
      <header className="hc-chat-head">
        <button type="button" className="hc-icon-button hc-back" onClick={backToList} aria-label="Back to chats"><ArrowLeft /></button>
        <span className="hc-avatar" aria-hidden="true"><Bot /></span>
        <div className="hc-chat-title">
          {renaming !== null ? <form onSubmit={(event) => { event.preventDefault(); void saveTitle(); }}><input autoFocus value={renaming} maxLength={120} onChange={(event) => setRenaming(event.target.value)} onBlur={() => void saveTitle()} aria-label="Chat name" /></form>
            : <strong>{active ? titleFor(active) : "Hermes · personal"}</strong>}
          <small className={classes(streaming && "hc-typing")}>{streaming ? status || "typing…" : "personal assistant"}</small>
        </div>
        {active && renaming === null && <div className="hc-head-actions">
          {confirmDelete ? <>
            <span className="hc-confirm">Delete chat?</span>
            <button type="button" className="hc-icon-button danger" onClick={() => void deleteChat()} aria-label="Confirm delete"><Check /></button>
            <button type="button" className="hc-icon-button" onClick={() => setConfirmDelete(false)} aria-label="Cancel delete"><X /></button>
          </> : <>
            <button type="button" className="hc-icon-button" onClick={() => setRenaming(active.title || titleFor(active))} disabled={streaming} aria-label="Rename chat" title="Rename"><Pencil /></button>
            <button type="button" className="hc-icon-button" onClick={() => setConfirmDelete(true)} disabled={streaming} aria-label="Delete chat" title="Delete"><Trash2 /></button>
          </>}
        </div>}
      </header>

      <div className="hc-messages" ref={scrollRef} onScroll={(event) => { const el = event.currentTarget; stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }} aria-live="polite">
        {loadingMessages ? <p className="hc-empty"><Loader2 className="hc-spin" /> Loading messages…</p>
          : messages.length === 0 ? <div className="hc-welcome"><span className="hc-avatar large" aria-hidden="true"><Bot /></span><strong>Hermes · personal</strong><p>Your personal-profile agent, with its own memory and skills. Messages here stay separate from Telegram.</p></div>
          : messages.map((message, index) => {
            const previous = messages[index - 1];
            const newDay = !previous || !sameDay(previous.time, message.time);
            return <Fragment key={message.key}>
              {newDay && <div className="hc-day"><span>{dayLabel(message.time)}</span></div>}
              {message.role === "notice" ? <div className="hc-notice">{message.content}</div> :
                <div className={classes("hc-bubble", message.role === "user" ? "out" : "in", message.failed && "failed")}>
                  {message.tools && message.tools.length > 0 && <div className="hc-tools">{message.tools.map((tool) => <span key={tool}><Wrench />{tool.replace(/_/g, " ")}</span>)}</div>}
                  {message.role === "assistant" ? (message.content ? <div className="hc-md"><Markdown text={message.content} /></div> : <span className="hc-dots" aria-label="Hermes is typing"><i /><i /><i /></span>)
                    : <div className="hc-plain">{message.content}</div>}
                  <time>{clock(message.time)}</time>
                </div>}
            </Fragment>;
          })}
      </div>

      <form className="hc-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea ref={inputRef} rows={1} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} placeholder="Message" aria-label="Message Hermes" maxLength={32000} />
        {streaming ? <button type="button" className="hc-send stop" onClick={() => abortRef.current?.abort()} aria-label="Stop reply"><Square /></button>
          : <button type="submit" className="hc-send" disabled={!draft.trim()} aria-label="Send"><SendHorizontal /></button>}
      </form>
    </div>
  </section>;
}
