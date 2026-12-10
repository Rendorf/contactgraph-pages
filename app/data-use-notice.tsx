/**
 * Fields the servers send to OpenAI for message generation, in the words the notices use (B-023).
 * Keep in step with the recipient payload in scripts/firebase-bridge.mjs and the Mac/Hermes server; a test compares them.
 */
export const GENERATION_FIELDS = ["names", "roles", "departments", "organizations", "address preferences"] as const;
const fieldList = GENERATION_FIELDS.join(", ");

/** A key that changes whenever the generator opens, the occasion changes, or a recipient is added or removed. The "include notes" consent is reset whenever it changes, so consent never carries over to a different recipient set. */
export function notesConsentKey(open: boolean, occasionId: string | undefined, recipientIds: Iterable<string>) {
  return `${open ? "open" : "closed"}|${occasionId ?? ""}|${[...new Set(recipientIds)].sort().join(",")}`;
}

export function GenerationDataNotice({ includeNotes, onChange, disabled = false }: {
  includeNotes: boolean; onChange: (value: boolean) => void; disabled?: boolean;
}) {
  return <div className="my-3 space-y-2 text-sm text-slate-700">
    <p>Generating sends the selected {fieldList}, the occasion and your guidance to OpenAI. Drafts are saved in ContactGraph.</p>
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input type="checkbox" checked={includeNotes} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className="size-5 shrink-0" />
      <span>Also include saved contact notes for this request. Notes may contain sensitive information. The tick clears when recipients change.</span>
    </label>
  </div>;
}

/** One line beside the Regenerate buttons: exactly what a regeneration sends. Regenerate never sends saved notes. */
export function RegenerateDataNotice({ id, guidance }: { id: string; guidance: boolean }) {
  return <p id={id} className="regenerate-notice text-xs text-slate-600">Regenerate sends that person&rsquo;s name, role, department, organization and address preference{guidance ? ", the occasion and your guidance" : " and the occasion"} to OpenAI. Saved notes are never sent.</p>;
}

export function ExternalDataNotice() {
  return <section className="rounded-xl border bg-white p-5 text-sm text-slate-700" aria-label="External services and your data">
    <h2 className="mb-2 font-semibold text-slate-950">External services and your data</h2>
    <p>Message generation sends the selected contacts&rsquo; {fieldList}, the occasion and any guidance you enter to OpenAI. Saved notes are excluded unless you opt in for that request; Regenerate never sends them. API keys stay on the server.</p>
    <p className="mt-2">OSINT searches send names and search terms to the configured search services. Profile and feed lookups contact the selected websites. Enable monitoring only for contacts you choose. Review findings before adding them to a contact.</p>
    <p className="mt-2">The shared web app stores records and photos in Firebase. Trusted-device offline access keeps a copy in this browser; sign out and discard local data before sharing the device.</p>
  </section>;
}
