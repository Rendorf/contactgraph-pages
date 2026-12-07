import { auth } from "./firebase";

// This is the stable service URL, not a revision URL. Keep the destination
// compile-time fixed because Firebase ID tokens must never follow user input or
// a loosely controlled runtime setting to another origin.
const origin = "https://contactgraph-osint-api-el2lney4da-ew.a.run.app";
const paths = {
  availability: "/v1/firebase/availability",
  settings: "/v1/firebase/settings",
  key: "/v1/firebase/openai-key",
  model: "/v1/firebase/openai-model",
  birthday: "/v1/firebase/birthday",
  holiday: "/v1/firebase/holiday",
} as const;

async function authorizedFetch(path: string, options: RequestInit, timeout: number) {
  const user = auth?.currentUser;
  if (!user) throw new Error("Sign in before using cloud features.");
  if (!navigator.onLine) throw new Error("Connect to the internet before using cloud features.");
  try {
    const headers = new Headers(options.headers);
    headers.set("authorization", `Bearer ${await user.getIdToken()}`);
    if (options.body) headers.set("content-type", "application/json");
    return await fetch(`${origin}${path}`, {
      ...options,
      headers,
      cache: "no-store",
      signal: options.signal ?? AbortSignal.timeout(timeout),
    });
  } catch { throw new Error("The ContactGraph cloud service is unavailable. Try again shortly."); }
}

export async function hermesRequest(name: keyof typeof paths, options: RequestInit = {}) {
  const response = await authorizedFetch(paths[name], options, name === "holiday" || name === "birthday" ? 75_000 : 12_000);
  const body = await response.json().catch(() => ({})) as { error?: unknown };
  if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "The cloud service could not complete the request.");
  return body;
}

export function hermesOsintFetch(path: string, options: RequestInit = {}) {
  if (!/^\/api\/osint(?:\/|$)/.test(path) || path.includes("?") || path.includes("#")) throw new Error("Invalid OSINT path.");
  return authorizedFetch(path.replace(/^\/api\/osint/, "/v1/firebase/osint"), options, /\/(?:search|run)$/.test(path) ? 300_000 : 30_000);
}

// Hermes chat (B-105) runs on the owner's private Hermes server, reachable only over Tailscale.
// Like the cloud origin above, its address is fixed at build time (repository variable
// HERMES_CHAT_ORIGIN), so ID tokens never follow a runtime setting to another origin.
const hermesChatOrigin = (() => {
  const value = import.meta.env.VITE_HERMES_CHAT_ORIGIN?.trim() ?? "";
  return /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?$/i.test(value) ? value : "";
})();
const chatError = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });

export async function hermesChatFetch(path: string, options: RequestInit = {}) {
  if (!/^\/api\/hermes-chat\/[A-Za-z0-9_/-]+$/.test(path)) return chatError(400, "Invalid chat path.");
  if (!hermesChatOrigin) return chatError(503, "Hermes chat is not set up in this build of the app.");
  const user = auth?.currentUser;
  if (!user) return chatError(401, "Sign in to chat with Hermes.");
  const headers = new Headers(options.headers);
  headers.set("authorization", `Bearer ${await user.getIdToken()}`);
  if (options.body) headers.set("content-type", "application/json");
  try {
    return await fetch(`${hermesChatOrigin}/v1/firebase/hermes-chat/${path.slice("/api/hermes-chat/".length)}`, { ...options, headers, cache: "no-store", credentials: "omit" });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    return chatError(502, "Can't reach your Hermes server. Hermes chat works on devices connected to your Tailscale network.");
  }
}
