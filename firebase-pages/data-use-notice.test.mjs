import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

// B-023: the data-use notices must name exactly the contact fields the servers send to OpenAI, and the notes consent must not survive a recipient change.
const require = createRequire(import.meta.url);
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const noticeSource = readFileSync(new URL("../app/data-use-notice.tsx", import.meta.url), "utf8");
const bridgeSource = readFileSync(new URL("../scripts/firebase-bridge.mjs", import.meta.url), "utf8");
const holidaySource = readFileSync(new URL("../app/message-generator.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(noticeSource, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  .replace(/from "react\/jsx-runtime"/, 'from "data:text/javascript;base64,' + Buffer.from('export const { jsx, jsxs, Fragment } = globalThis.__jsxRuntime;').toString("base64") + '"');
globalThis.__jsxRuntime = require("react/jsx-runtime");
const notice = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString("base64")}`);
const render = (element) => renderToStaticMarkup(element);

// The per-recipient payload the Cloud Run bridge builds for holiday generation, keyed by contact field.
const recipientBlock = /const recipients = contacts\.map\(\(contact\) => \(\{([\s\S]*?)\}\)\);/.exec(bridgeSource)?.[1];
const payloadFields = [...recipientBlock.matchAll(/(?:^|[\s{,])(\w+): (?:limited\()?contact\.(\w+)/g)].map((m) => m[1]);
const wordFor = { saved_name: "names", role: "roles", department: "departments", organization: "organizations", interaction_type: "address preferences" };

test("the bridge sends department, and every contact field it sends is named in the generation notice", () => {
  assert.ok(payloadFields.includes("department"), "bridge recipients carry department");
  assert.ok(recipientBlock.includes("contact_id: contact.id"));
  const sent = payloadFields.filter((field) => field !== "contact_id" && field !== "notes");
  assert.deepEqual(sent.sort(), Object.keys(wordFor).sort(), "every sent field has a word in the notice; update GENERATION_FIELDS when the payload changes");
  for (const field of sent) assert.ok(notice.GENERATION_FIELDS.includes(wordFor[field]), `${field} is disclosed as "${wordFor[field]}"`);
  assert.equal(notice.GENERATION_FIELDS.length, sent.length, "the notice names nothing that is not sent");
  // Notes are sent only behind the per-request opt-in.
  assert.match(recipientBlock, /body\.include_notes === true \? \{ notes:/);
  const birthday = /async function generateBirthday[\s\S]*?\n\}/.exec(bridgeSource)[0];
  assert.match(birthday, /body\.include_notes === true \? `Saved notes:/);
});

test("generation, regenerate and account notices list the fields, including department, and regenerate never sends notes", () => {
  const generation = render(React.createElement(notice.GenerationDataNotice, { includeNotes: false, onChange() {} }));
  for (const word of notice.GENERATION_FIELDS) assert.ok(generation.includes(word), `generation notice names ${word}`);
  assert.ok(generation.includes("departments") && generation.includes("occasion") && generation.includes("guidance"));
  assert.ok(generation.includes("clears when recipients change"));
  const regenerate = render(React.createElement(notice.RegenerateDataNotice, { id: "n", guidance: true }));
  for (const word of ["name", "role", "department", "organization", "address preference", "occasion", "guidance"]) assert.ok(regenerate.includes(word), `regenerate notice names ${word}`);
  assert.ok(regenerate.includes("Saved notes are never sent"));
  assert.ok(!render(React.createElement(notice.RegenerateDataNotice, { id: "n", guidance: false })).includes("guidance"), "history regenerate sends no guidance and says none");
  const account = render(React.createElement(notice.ExternalDataNotice));
  assert.ok(account.includes("departments") && account.includes("Regenerate never sends them"));
  // The client regenerate calls never carry include_notes, so the servers' `include_notes === true` gate stays closed.
  const regenerateCalls = [...holidaySource.matchAll(/\/api\/holidays\/regenerate-message"[^\n]*body: JSON\.stringify\((\{[^}]*\})\)/g)].map((m) => m[1]);
  assert.equal(regenerateCalls.length, 2, "both Regenerate buttons found");
  for (const call of regenerateCalls) assert.ok(!call.includes("notes"), `regenerate payload has no notes: ${call}`);
  assert.ok(holidaySource.includes('aria-describedby="generator-regenerate-notice"') && holidaySource.includes('aria-describedby="history-regenerate-notice"'));
});

test("notes consent resets when the dialog opens, the occasion changes, or a recipient is added or removed", () => {
  const key = (open, holiday, ids) => notice.notesConsentKey(open, holiday, new Set(ids));
  const base = key(true, "h1", ["a", "b"]);
  assert.equal(key(true, "h1", ["b", "a"]), base, "order does not matter");
  assert.notEqual(key(true, "h1", ["a", "b", "c"]), base, "adding a recipient resets");
  assert.notEqual(key(true, "h1", ["a"]), base, "removing a recipient resets");
  assert.notEqual(key(true, "h2", ["a", "b"]), base, "changing the holiday resets");
  assert.notEqual(key(false, "h1", ["a", "b"]), base, "closing and reopening resets");
  assert.equal(key(true, undefined, []), "open||");
  // The generator stores consent under this key and reads it back only while the key is unchanged.
  assert.match(holidaySource, /const consentKey = notesConsentKey\(open, holiday\?\.id, selectedIds\);/);
  assert.match(holidaySource, /const includeNotes = notesConsent\.key === consentKey && notesConsent\.value;/);
  assert.match(holidaySource, /setNotesConsent\(\{ key: consentKey, value \}\)/);
});

test("the data-use notice is on the account screen of both builds, which every signed-in role can open", () => {
  for (const file of ["../app/settings-module.tsx", "../firebase-pages/settings-module.tsx"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    const account = source.slice(source.indexOf("export function AccountSettingsModule"));
    assert.ok(account.includes("<ExternalDataNotice />"), `${file}: account screen shows the notice`);
    assert.ok(!account.includes('can("settings.manage")'), `${file}: the account screen is not gated by settings.manage`);
  }
});
