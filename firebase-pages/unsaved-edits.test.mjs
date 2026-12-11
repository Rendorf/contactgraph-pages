import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

// B-052: unsaved contact edits are never lost silently.
const source = readFileSync(new URL("../app/contact-edits.ts", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const { contactJson, hasUnsavedEdits } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);
const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
const saved = { id: "c1", name: "Synthetic Person", emails: [{ label: "work", address: "person@example.com" }], phones: [], labels: ["Net"], notes: "", birthday: "" };

test("only real field changes count as unsaved edits", () => {
  assert.equal(hasUnsavedEdits(saved, structuredClone(saved)), false);
  assert.equal(hasUnsavedEdits(saved, { ...saved, photo_url: "blob:preview" }), false);
  assert.equal(hasUnsavedEdits(saved, { ...saved, name: "Synthetic Person Jr" }), true);
  assert.equal(hasUnsavedEdits(saved, { ...saved, labels: [] }), true);
  assert.equal(hasUnsavedEdits(saved, { ...saved, emails: [{ label: "work", address: "other@example.com" }] }), true);
  assert.equal(hasUnsavedEdits(null, saved), false);
  assert.equal(hasUnsavedEdits(saved, null), false);
  const template = { id: "new", name: "", emails: [], phones: [], labels: [], notes: "", birthday: "" };
  assert.equal(hasUnsavedEdits(template, structuredClone(template)), false);
  assert.equal(hasUnsavedEdits(template, { ...template, name: "A" }), true);
  assert.ok(!contactJson({ id: "c1", name: "N", photo_url: "x" }).includes("photo_url"));
});

test("the editor asks Save, Discard or Keep editing before closing, opening another person or leaving the page", () => {
  assert.ok(page.includes("hasUnsavedEdits(contact, draft)"));
  assert.ok(page.includes('window.addEventListener("beforeunload", warn)'));
  assert.ok(page.includes("<Sheet open={open} onOpenChange={(value) => value ? onOpenChange(true) : leave(() => onOpenChange(false))}>"));
  assert.ok(page.includes("onOpenContact={(id) => leave(() => onOpenContact?.(id))}"));
  assert.ok(page.includes("onClick={() => leave(() => onOpenChange(false))}>Cancel</Button>"));
  assert.ok(page.includes("<AlertDialogTitle>Save your changes?</AlertDialogTitle>"));
  for (const label of ["Keep editing</AlertDialogCancel>", ">Discard</Button>", '"Save"}</AlertDialogAction>']) assert.ok(page.includes(label), label);
  // Phone-size targets: every button of the dialog is 44 px tall (h-11).
  const dialog = page.slice(page.indexOf("Save your changes?"), page.indexOf("</AlertDialogFooter>", page.indexOf("Save your changes?")));
  assert.equal((dialog.match(/className="h-11"/g) ?? []).length, 3);
});
