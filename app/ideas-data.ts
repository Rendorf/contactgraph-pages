"use client";

import { useCallback, useEffect, useState } from "react";
import type { Idea, IdeaInput } from "./ideas-model";

/** Other open views refresh on this event; the Firebase adapter fires it on live updates too. */
export const IDEAS_EVENT = "contactgraph:collection:ideas";
/** Ideas reach the Mac and Hermes servers with B-115-2; until then the module exists only on the website. */
export const IDEAS_AVAILABLE = import.meta.env.MODE === "firebase-pages";

async function call<T>(path: string, method = "GET", payload?: unknown): Promise<T> {
  const response = await fetch(path, { method, headers: payload === undefined ? undefined : { "content-type": "application/json" }, body: payload === undefined ? undefined : JSON.stringify(payload) });
  const body = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? (method === "GET" ? "Ideas could not be loaded" : "The idea could not be saved."));
  if (method !== "GET") window.dispatchEvent(new Event(IDEAS_EVENT));
  return body;
}

export const fetchIdeas = async () => (await call<{ ideas?: Idea[] }>("/api/ideas")).ideas ?? [];
export const createIdea = async (input: IdeaInput) => (await call<{ idea: Idea }>("/api/ideas", "POST", input)).idea;
export const updateIdea = async (idea: IdeaInput & { id: string; revision?: number }) => (await call<{ idea: Idea }>(`/api/ideas/${encodeURIComponent(idea.id)}`, "PUT", idea)).idea;
export const deleteIdea = async (id: string) => { await call(`/api/ideas/${encodeURIComponent(id)}`, "DELETE"); };

/** All ideas the signed-in role may read, kept current while the view is open. */
export function useIdeas(enabled: boolean) {
  const [ideas, setIdeas] = useState<Idea[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    fetchIdeas().then((rows) => { if (active) { setIdeas(rows); setError(""); } })
      .catch((cause) => { if (active) setError(cause instanceof Error ? cause.message : "Ideas could not be loaded"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [enabled, version]);
  useEffect(() => {
    window.addEventListener(IDEAS_EVENT, reload);
    return () => window.removeEventListener(IDEAS_EVENT, reload);
  }, [reload]);
  return { ideas, loading, error, reload };
}

/** What the idea sheet should show: an existing idea, or a new one with a preset title or people. */
export type IdeaTarget = { id: string | null; title?: string; contactIds?: string[]; returnTo?: string };
