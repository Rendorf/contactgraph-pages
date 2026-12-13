import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire, Module } from "node:module";
import test from "node:test";

// Render the real components with synthetic data. No private health records enter this test.
const require = createRequire(import.meta.url);
const ts = require("typescript");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const root = new URL("../app/", import.meta.url);
const icon = () => null;
let model;
const mocks = {
  react: React,
  "react/jsx-runtime": require("react/jsx-runtime"),
  "lucide-react": new Proxy({}, { get: () => icon }),
  sonner: { toast: Object.assign(() => {}, { success() {}, error() {} }) },
  "@/components/ui/sheet": new Proxy({}, { get: () => icon }),
  "./auth-context": { useAuth: () => ({ can: () => true, user: null }) },
};
function load(name, extra = "") {
  const url = new URL(name, root), file = fileURLToPath(url);
  const code = ts.transpileModule(readFileSync(url, "utf8") + extra, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  const loaded = new Module(file);
  loaded.filename = file;
  loaded.paths = Module._nodeModulePaths(dirname(file));
  loaded.require = (request) => request === "./health-model" ? model : request in mocks ? mocks[request] : require(request);
  loaded._compile(code, file);
  return loaded.exports;
}
model = load("health-model.ts");
const ui = load("health-module.tsx", "\nexport { SelfDashboard, FamilyDashboard, DashboardSummary, DashboardBoundary };\n");
const today = "2026-12-08";
const self = model.validateProfile({ ...model.defaultProfile("self", "Synthetic Person"), id: "self", created_on: today,
  habits: [{ id: "run", label: "Run", group: "good", target: { direction: "min", percent: 20 }, weight: -0.3 },
    { id: "secret", label: "Synthetic private marker", group: "private", target: { direction: "max", percent: 10 }, weight: null }],
}, "self");
const family = model.validateProfile({ ...model.defaultProfile("family", "Synthetic Family"), id: "12345678", created_on: today }, "12345678");
const familyEntries = model.entriesFor({ months: [
  { profile_id: "12345678", month: "2025-03", days: { "02": model.validateDay({ symptoms: ["Cough"], doses: [{ time: "08:00", name: "Synthetic syrup" }] }) } },
  { profile_id: "12345678", month: "2026-12", days: { "05": model.validateDay({ symptoms: ["Cough"], doses: [{ time: "", name: "Synthetic syrup" }] }) } },
] }, "12345678");
const entries = model.entriesFor({ months: [
  { profile_id: "self", month: "2025-12", days: { "07": model.validateDay({ score: 8, habits: ["run"] }) } },
  { profile_id: "self", month: "2026-12", days: {
    "06": model.validateDay({ score: 7, symptoms: ["Cough"] }),
    "07": model.validateDay({ score: 9, habits: ["run", "secret"], sleep: { total: 420 } }),
    "08": { score: 100 }, // A bad cached day must not blank the dashboard.
  } },
] }, "self");
const years = [2025];
const props = (profile, period = "30", showPrivate = false) => ({ profile, entries: profile.kind === "self" ? entries : familyEntries, today, period, years,
  onPeriod() {}, colorBy: profile.kind === "self" ? "score" : "unwell", onColorBy() {}, showPrivate, onPrivate() {}, onLog() {}, canManage: true,
});

test("self and family dashboards render across current and earlier periods", () => {
  assert.equal(entries.has("2026-12-08"), false);
  for (const [profile, Component] of [[self, ui.SelfDashboard], [family, ui.FamilyDashboard]]) {
    for (const period of ["30", "year", "y2025"]) {
      const html = renderToStaticMarkup(React.createElement(Component, props(profile, period)));
      assert.match(html, /hl-dash/);
    }
  }
});

test("dashboard fallback keeps useful counts and hides private habits", () => {
  const summary = (profile, showPrivate = false) => renderToStaticMarkup(React.createElement(ui.DashboardSummary, props(profile, "30", showPrivate)));
  const hidden = summary(self);
  assert.match(hidden, /Dashboard summary/);
  assert.match(hidden, /Year by year/);
  assert.match(hidden, /Recent entries/);
  assert.doesNotMatch(hidden, /Synthetic private marker/);
  assert.doesNotMatch(hidden, /Tue 8 Dec/);
  assert.match(summary(self, true), /Synthetic private marker/);
  assert.match(summary(family), /Illness episodes/);
  assert.deepEqual(ui.DashboardBoundary.getDerivedStateFromError(), { failed: true });
});

test("the spreadsheet's monthly figures table and year comparisons render for the chosen year", () => {
  const thisYear = renderToStaticMarkup(React.createElement(ui.SelfDashboard, props(self, "30")));
  assert.match(thisYear, /Month by month, 2026/);
  assert.match(thisYear, /<tfoot>.*Total.*Average/s);
  assert.match(thisYear, /Year comparison/);
  assert.match(thisYear, /hl-legend/);
  assert.doesNotMatch(thisYear, /Synthetic private marker/);
  const earlier = renderToStaticMarkup(React.createElement(ui.SelfDashboard, props(self, "y2025", true)));
  assert.match(earlier, /Month by month, 2025/);
  assert.match(earlier, /Synthetic private marker/);
  const familyHtml = renderToStaticMarkup(React.createElement(ui.FamilyDashboard, props(family, "year")));
  assert.match(familyHtml, /Year comparison/);
  assert.match(familyHtml, /Synthetic syrup/);
});
