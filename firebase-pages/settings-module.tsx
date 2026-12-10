import { ExternalDataNotice } from "../app/data-use-notice";
import { AppearanceSettings } from "../app/appearance";
import { useEffect, useState } from "react";
import { doc, onSnapshot, runTransaction } from "firebase/firestore";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { useAuth } from "./auth-context";
import { auth, db, isTrustedDevice, keepsSignedIn, secureSignOut, setKeepSignedIn, setTrustedDevice } from "./firebase";
import { toast } from "sonner";
import { syncVerification } from "./sync-verification";

type SyncControl = {
  status: "idle" | "queued" | "running" | "succeeded" | "failed" | "conflicts";
  request_id?: string;
  worker_seen_at?: string;
  started_at?: string;
  finished_at?: string;
  error?: string;
  result?: { contacts?: number; meetings?: number; firestore_writes?: number; local_changes?: number; hermes_changes?: number; hermes_included?: boolean };
  last_verified_at?: string;
  last_verified_copies?: string;
  last_hermes_verified_at?: string;
};

function ThreeWaySyncCard() {
  const { can } = useAuth();
  const [control, setControl] = useState<SyncControl | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submittedId, setSubmittedId] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!can("sync.run") || !db) return;
    return onSnapshot(doc(db, "sync_control", "threeway"), (snapshot) => {
      setControl(snapshot.exists() ? snapshot.data() as SyncControl : null);
      setLoading(false);
      setError("");
    }, () => { setLoading(false); setError("Sync status is unavailable. Try again when connected."); });
  }, [can]);
  useEffect(() => {
    if (!submittedId || control?.request_id !== submittedId) return;
    if (control.status === "succeeded") { toast.success(control.result?.hermes_included ? "Hermes, Mac and Firebase are synchronized." : "Mac and Firebase are synchronized."); setSubmittedId(""); }
    if (control.status === "failed" || control.status === "conflicts") { toast.error(control.error || "Sync needs attention on the Mac."); setSubmittedId(""); }
  }, [control, submittedId]);
  if (!can("sync.run")) return null;
  const busy = control?.status === "queued" || control?.status === "running";
  const runnerOnline = Boolean(control?.worker_seen_at && Date.now() - Date.parse(control.worker_seen_at) < 120_000);
  const verification = syncVerification(control);
  const run = async () => {
    const firestore = db;
    if (!firestore || !auth?.currentUser) return toast.error("Sign in again before starting synchronization.");
    setSubmitting(true);
    try {
      const requestId = crypto.randomUUID();
      const request = { status: "queued", request_id: requestId, requested_at: new Date().toISOString(), requested_by: auth.currentUser.uid };
      await runTransaction(firestore, async (transaction) => {
        const reference = doc(firestore, "sync_control", "threeway");
        const snapshot = await transaction.get(reference);
        if (snapshot.exists() && ["queued", "running"].includes(String(snapshot.data().status))) throw new Error("A sync is already in progress.");
        if (snapshot.exists()) transaction.update(reference, request);
        else transaction.set(reference, { id: "threeway", ...request });
      });
      setSubmittedId(requestId);
      toast.success("Sync requested. The Mac runner will start it shortly.");
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : "Could not request synchronization."); }
    finally { setSubmitting(false); }
  };
  return <section className="settings-card settings-primary-card" aria-live="polite">
    <div className="settings-card-body">
      <h2>Mac · Firebase sync</h2>
      <p>Merge contact, meeting, holiday, canvas, follow-up, OSINT and photo changes between this Mac and Firebase. This sync works while Hermes is offline.</p>
      {error && <p role="alert">{error}</p>}
      <div className="settings-current">
        <div><span>Sync status</span><strong>{loading ? "Loading…" : control?.status === "queued" ? "Waiting for Mac" : control?.status === "running" ? "Synchronizing…" : control?.status === "succeeded" ? "Completed" : control?.status === "conflicts" ? "Needs conflict review" : control?.status === "failed" ? "Failed" : "Ready"}</strong></div>
        <div><span>Mac runner</span><strong>{loading ? "Checking…" : runnerOnline ? "Online" : "Offline"}</strong></div>
        {control?.finished_at && <div><span>Last finished</span><strong>{new Date(control.finished_at).toLocaleString()}</strong></div>}
        {!loading && <div><span>Last verified</span><strong>{verification.label}</strong></div>}
        {!loading && verification.copies.length > 0 && <div><span>Copies verified</span><strong>{verification.copies.join(", ")}</strong></div>}
      </div>
      {!loading && verification.warning && <p role="status" className="settings-verification-warning">{verification.warning}. Run the sync, or include Hermes from the Mac, to refresh the check.</p>}
      {control?.status === "succeeded" && control.result && <p role="status">{control.result.contacts ?? 0} contacts · {control.result.meetings ?? 0} meetings · {control.result.firestore_writes ?? 0} Firebase changes · {control.result.local_changes ?? 0} Mac changes{control.result.hermes_included ? ` · ${control.result.hermes_changes ?? 0} Hermes changes` : " · Hermes excluded"}</p>}
      {(control?.status === "failed" || control?.status === "conflicts") && <p role="alert">{control.error || "Review the private sync report on the Mac."}</p>}
      <Button disabled={loading || submitting || busy || Boolean(error)} onClick={() => void run()}>{submitting ? "Requesting…" : control?.status === "running" ? "Sync in progress" : control?.status === "queued" ? "Waiting for Mac" : "Sync Mac and Firebase"}</Button>
      {!runnerOnline && !loading && <p>The Mac must be awake with Docker running and an internet connection. A request will wait until its runner starts.</p>}
    </div>
  </section>;
}

function TrustedDeviceCard() {
  const [trusted, setTrusted] = useState(isTrustedDevice);
  return <section className="settings-card settings-primary-card"><div className="settings-card-body"><h2>Offline access</h2><p>Keep a cached copy of your private CRM data on this trusted device so routine edits can be made without a connection. Turning this off removes the cache after all local edits are synced.</p>
    <label className="accounts-check"><input type="checkbox" checked={trusted} onChange={(event) => setTrusted(event.target.checked)} />Trust this device for offline access</label>
    <Button onClick={() => void setTrustedDevice(trusted).then(() => { toast.success("Device preference saved"); setTimeout(() => window.location.reload(), 500); }).catch((error) => toast.error(error instanceof Error ? error.message : "Could not save device preference"))} disabled={trusted === isTrustedDevice()}>Save device preference</Button>
  </div></section>;
}

function KeepSignedInCard() {
  const [keep, setKeep] = useState(keepsSignedIn);
  const [saving, setSaving] = useState(false);
  const save = async (enabled: boolean) => {
    setSaving(true);
    try { await setKeepSignedIn(enabled); setKeep(enabled); toast.success(enabled ? "This device will stay signed in until you sign out" : "This device will ask you to sign in again after the browser session ends"); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Could not save the sign-in preference"); }
    finally { setSaving(false); }
  };
  return <section className="settings-card"><div className="settings-card-body"><h2>Stay signed in</h2><p>Remember your Google sign-in on this device until you press Sign out, for example in a home-screen app on your phone. Only the sign-in is kept: your contacts still load fresh and are not stored on the device. Anyone who can unlock this device can open ContactGraph.</p>
    <label className="accounts-check"><input type="checkbox" checked={keep || isTrustedDevice()} disabled={saving || isTrustedDevice()} onChange={(event) => void save(event.target.checked)} />Keep me signed in on this device</label>
    {isTrustedDevice() && <p>Offline access is on for this device, so it already stays signed in.</p>}
  </div></section>;
}

type OpenAiStatus = { configured: boolean; source: "settings" | "environment" | null; key_hint: string; model: string };

function OpenAiCard() {
  const { can } = useAuth();
  const [status, setStatus] = useState<OpenAiStatus | null>(null);
  const [available, setAvailable] = useState(false);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState("");
  const [model, setModel] = useState("gpt-6-astra");
  const load = async () => {
    setChecking(true);
    try {
      const response = await fetch("/api/settings", { cache: "no-store" });
      const body = await response.json().catch(() => ({})) as OpenAiStatus & { error?: string };
      if (!response.ok) throw new Error(body.error || "The cloud service is unavailable.");
      setStatus(body); setModel(body.model); setAvailable(true);
    } catch { setStatus(null); setAvailable(false); }
    finally { setChecking(false); }
  };
  useEffect(() => { if (!can("settings.manage")) return; const timer = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(timer); }, [can]);
  if (!can("settings.manage")) return null;
  const managed = status?.source === "environment";
  const change = async (method: "PUT" | "DELETE", path: string, payload?: object) => {
    setBusy(true);
    try {
      const response = await fetch(path, { method, headers: { "content-type": "application/json" }, body: payload ? JSON.stringify(payload) : undefined });
      const body = await response.json().catch(() => ({})) as OpenAiStatus & { error?: string };
      if (!response.ok) throw new Error(body.error || "OpenAI settings could not be saved.");
      setStatus(body); setModel(body.model); setKey("");
      toast.success(method === "DELETE" ? "Saved OpenAI key removed" : "OpenAI settings verified and saved");
    } catch (error) { toast.error(error instanceof Error ? error.message : "OpenAI settings could not be saved."); }
    finally { setBusy(false); }
  };
  return <section className="settings-card settings-primary-card" aria-live="polite"><div className="settings-card-body">
    <h2>OpenAI message generation</h2>
    <p>The production key is stored in Google Secret Manager and is never sent to the browser.</p>
    <div className="settings-current"><div><span>Cloud service</span><strong>{checking ? "Checking…" : available ? "Online" : "Unavailable"}</strong></div><div><span>API key</span><strong>{status?.configured ? `${status.key_hint}${managed ? " · managed" : ""}` : "Not configured"}</strong></div><div><span>Model</span><strong>{status?.model || "—"}</strong></div></div>
    {!available && <p role="status">The cloud service is unavailable. Other ContactGraph features continue to work.</p>}
    {managed && <p role="status">The API key and model are deployment settings. Rotate them in Google Secret Manager and Cloud Run.</p>}
    <Button variant="outline" onClick={() => void load()} disabled={busy || checking}>{checking ? "Checking…" : "Check service again"}</Button>
    {!managed && <label className="settings-key-field"><span>{status?.configured ? "Replace OpenAI API key" : "OpenAI API key"}</span><div><Input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(event) => setKey(event.target.value)} placeholder="sk-…" aria-label="OpenAI API key" disabled={!available || busy} /><Button disabled={!available || busy || !key.trim()} onClick={() => void change("PUT", "/api/settings/openai", { api_key: key.trim() })}>{busy ? "Saving…" : "Verify and save"}</Button></div></label>}
    {!managed && <label className="settings-model-field"><span>Generation model</span><div><NativeSelect value={model} onChange={(event) => setModel(event.target.value)} aria-label="OpenAI generation model" disabled={!available || busy}>{!["gpt-6-astra", "gpt-6.1-sol", "gpt-6-luna"].includes(model) && <NativeSelectOption value={model}>{model}</NativeSelectOption>}<NativeSelectOption value="gpt-6-astra">GPT-6 Astra</NativeSelectOption><NativeSelectOption value="gpt-6.1-sol">GPT-6.1 Sol</NativeSelectOption><NativeSelectOption value="gpt-6-luna">GPT-6 Luna</NativeSelectOption></NativeSelect><Button variant="outline" disabled={!available || busy || !status?.configured || !model || model === status.model} onClick={() => void change("PUT", "/api/settings/openai-model", { model })}>Save model</Button></div></label>}
    {status?.source === "settings" && <Button variant="outline" disabled={!available || busy} onClick={() => { if (window.confirm("Remove the OpenAI API key saved for this service?")) void change("DELETE", "/api/settings/openai"); }}>Remove saved key</Button>}
  </div></section>;
}

export function SettingsModule({ embedded = false }: { embedded?: boolean }) {
  return <div className={embedded ? "settings-content" : "settings-module"}>
    {!embedded && <div className="module-heading"><div><p className="eyebrow">Administration</p><h1 className="module-title">Settings</h1></div></div>}
    <ExternalDataNotice />
    <div className="settings-grid"><ThreeWaySyncCard /><OpenAiCard /><KeepSignedInCard /><TrustedDeviceCard /><section className="settings-card"><div className="settings-card-body"><h2>Live OSINT</h2><p>Managed collection runs in Google Cloud. Saved history remains private in Firestore and access-controlled by your ContactGraph role.</p></div></section></div>
  </div>;
}

export function AccountSettingsModule() {
  const { user } = useAuth();
  const logout = async () => {
    try { await secureSignOut(); }
    catch (error) {
      if (!(error instanceof Error) || !error.message.includes("Unsynced edits") || !window.confirm("Discard unsynced edits on this device and sign out?")) { toast.error(error instanceof Error ? error.message : "Could not sign out"); return; }
      await secureSignOut(true);
    }
    window.location.assign(import.meta.env.BASE_URL);
  };
  return <div className="settings-content"><ExternalDataNotice /><div className="settings-grid"><AppearanceSettings /><section className="settings-card"><div className="settings-card-body"><h2>Account</h2><p>{user?.display_name} · {user?.username}</p><p>Role: {user?.role_id}</p><Button variant="outline" onClick={() => { void logout().catch((error) => toast.error(error instanceof Error ? error.message : "Could not sign out")); }}>Sign out</Button></div></section><KeepSignedInCard /><TrustedDeviceCard /></div></div>;
}
