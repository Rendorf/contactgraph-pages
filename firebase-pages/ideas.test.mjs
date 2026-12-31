import assert from "node:assert/strict";
import { test, after } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Ideas (B-115): wikilink model, rendering and the privacy boundaries. Made-up data only.
const directory = mkdtempSync(path.join(tmpdir(), "contactgraph-ideas-test-"));
after(() => rmSync(directory, { recursive: true, force: true }));
const app = fileURLToPath(new URL("../", import.meta.url));
const read = (file) => readFileSync(path.join(app, file), "utf8");
const output = path.join(directory, "ideas.cjs");
await build({
  stdin: { contents: `export * from './app/ideas-model';
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import { Markdown } from './app/markdown';
    import { IdeaLinksPanel, IdeaPreview } from './app/idea-editor';
    import { IdeaListView, IdeasEmpty } from './app/ideas-module';
    export const html = (Component, props) => renderToStaticMarkup(React.createElement(Component, props));
    export { Markdown, IdeaLinksPanel, IdeaPreview, IdeaListView, IdeasEmpty };`, resolveDir: app, loader: "tsx" },
  absWorkingDir: app, outfile: output, bundle: true, platform: "node", format: "cjs", jsx: "automatic", logLevel: "silent",
  define: { "import.meta.env.MODE": JSON.stringify("test"), "import.meta.env.BASE_URL": JSON.stringify("/") },
});
const m = createRequire(import.meta.url)(output);
const idea = (id, title, body = "", extra = {}) => ({ id: `idea-${id.padStart(20, "0")}`, title, body, contact_ids: [], labels: [], aliases: [], created_on: "2026-12-21", ...extra });

test("titles are cleaned, limited and keyed without merging distinct letters", () => {
  assert.equal(m.cleanTitle("  Regional   study tour "), "Regional study tour");
  for (const bad of ["", "   ", "x".repeat(121), "A [[link]]", "Heading # part", "Block ^ref", "Pipe | alias", "Back\\slash", "Bell\u0007", 7]) assert.throws(() => m.cleanTitle(bad), String(bad));
  assert.equal(m.cleanTitle("Plan: Bakı / Москва"), "Plan: Bakı / Москва");
  assert.equal(m.titleKey(" Böyük  Fikir "), m.titleKey("böyük fikir"));
  assert.equal(m.titleKey("Идея Года"), m.titleKey("идея года"));
  assert.notEqual(m.titleKey("Səs"), m.titleKey("Ses"));
  assert.notEqual(m.titleKey("Idea"), m.titleKey("Idéa"));
});

test("stored ideas are validated, sorted and limited", () => {
  const stored = m.validateIdea(idea("1", "Tour", "Text\r\n", { contact_ids: ["b", "a", "a"], labels: [" Zeta ", "Alpha", "Alpha"], aliases: ["Old", "old", "Tour"], revision: 3 }));
  assert.deepEqual(stored.contact_ids, ["a", "b"]);
  assert.deepEqual(stored.labels, ["Alpha", "Zeta"]);
  assert.deepEqual(stored.aliases, ["Old"]);
  assert.equal(stored.body, "Text");
  assert.equal(stored.revision, 3);
  for (const bad of [
    { id: "idea-1" }, { created_on: "21.12.2026" }, { body: "x".repeat(20001) }, { body: "a\u0000b" },
    { contact_ids: Array.from({ length: 51 }, (_, n) => `p${n}`) }, { contact_ids: ["bad id"] },
    { labels: Array.from({ length: 21 }, (_, n) => `t${n}`) }, { labels: ["x".repeat(201)] }, { aliases: "Old" },
  ]) assert.throws(() => m.validateIdea({ ...idea("1", "Tour"), ...bad }), JSON.stringify(bad).slice(0, 40));
  assert.match(m.newIdeaId(), /^idea-[0-9a-f]{20}$/);
  assert.deepEqual(m.renamedAliases({ title: "First", aliases: [] }, "Second"), ["First"]);
  assert.deepEqual(m.renamedAliases({ title: "First", aliases: ["Second"] }, "Second"), ["First"]);
  assert.deepEqual(m.renamedAliases({ title: "Same", aliases: [] }, "same"), []);
});

test("wikilinks are parsed outside code only, with aliases and positions", () => {
  const body = "See [[Tour]] and [[ tour |the trip]].\n`[[Not a link]]`\n```\n[[Also not]]\n```\n[[Bad # title]] [[Новая идея]]";
  const links = m.parseWikilinks(body);
  assert.deepEqual(links.map((link) => [link.title, link.alias]), [["Tour", ""], ["tour", "the trip"], ["Новая идея", ""]]);
  assert.equal(body.slice(links[0].start, links[0].end), "[[Tour]]");
  const query = m.openLinkQuery("Write [[Tou", 11);
  assert.deepEqual(query, { start: 6, query: "Tou" });
  assert.equal(m.openLinkQuery("Done [[Tour]] ", 14), null);
  assert.equal(m.openLinkQuery("`code [[x` after", 9), null);
  assert.equal(m.cleanTitle("Line\nbreak"), "Line break");
  assert.deepEqual(m.insertLink("Write [[Tou]] more", 11, 6, "Tour"), { text: "Write [[Tour]] more", caret: 14 });
});

test("links resolve by title, then former title; ties go to the oldest idea; backlinks follow", () => {
  const ideas = [
    idea("2", "Tour", "", { created_on: "2026-12-20" }),
    idea("1", "tour", "", { created_on: "2026-12-21" }),
    idea("3", "Budget", "Needs [[Tour]] and [[Old budget]] and [[Missing]] and [[Budget]]", { aliases: ["Old budget"] }),
    idea("4", "Notes", "Back to [[old budget|the budget]]"),
  ];
  const index = m.titleIndex(ideas);
  assert.equal(index.get(m.titleKey("Tour")), ideas[0].id);
  assert.equal(index.get(m.titleKey("Old budget")), ideas[2].id);
  assert.deepEqual([...m.duplicateTitleKeys(ideas)], [m.titleKey("Tour")]);
  const outgoing = m.outgoingLinks(ideas[2], index);
  assert.deepEqual(outgoing.map((link) => [link.title, link.targetId]), [["Tour", ideas[0].id], ["Missing", null]], "self-links are dropped, aliases resolve to self");
  assert.deepEqual(m.backlinks(ideas, ideas[2].id, index).map((item) => item.id), [ideas[3].id]);
  assert.deepEqual(m.backlinks(ideas, ideas[0].id, index).map((item) => item.id), [ideas[2].id]);
});

test("tag view separates direct tags from tags reached through people", () => {
  const ideas = [idea("1", "A", "", { labels: ["Education"] }), idea("2", "B", "", { contact_ids: ["p1"] }), idea("3", "C", "", { contact_ids: ["p2"] })];
  const { direct, viaPeople } = m.ideasForTag(ideas, "Education", [{ id: "p1", labels: ["Education"] }, { id: "p2", labels: [] }]);
  assert.deepEqual(direct.map((item) => item.title), ["A"]);
  assert.deepEqual(viaPeople.map((item) => item.title), ["B"]);
  assert.equal(m.shortTitle("A very long idea title here"), "A very long…");
  assert.equal(m.shortTitle("Regional study tour"), "Regional study to…");
  assert.equal(m.excerpt("# Heading\n- point with [[Tour|the trip]] and `code`"), "Heading point with the trip and code");
});

test("previews escape HTML and mark unresolved links; chat Markdown keeps [[ ]] as text", () => {
  const index = m.titleIndex([idea("1", "Tour")]);
  const preview = m.html(m.IdeaPreview, { body: "<script>alert(1)</script> [[Tour|the trip]] [[Missing]] `[[Tour]]`", index, onOpen: () => {}, onCreate: () => {} });
  assert.doesNotMatch(preview, /<script>/);
  assert.match(preview, /&lt;script&gt;/);
  assert.match(preview, /<button[^>]*class="wikilink"[^>]*>the trip<\/button>/);
  assert.match(preview, /class="wikilink unresolved"[^>]*>Missing</);
  assert.match(preview, /<code>\[\[Tour\]\]<\/code>/);
  const chat = m.html(m.Markdown, { text: "Plain [[Tour]] **bold**" });
  assert.match(chat, /Plain \[\[Tour\]\] <strong>bold<\/strong>/);
  const readOnly = m.html(m.IdeaPreview, { body: "[[Missing]]", index, onOpen: () => {} });
  assert.doesNotMatch(readOnly, /<button/);
});

test("list, empty state and links panel render for owners and viewers", () => {
  const rows = m.html(m.IdeaListView, { ideas: [idea("1", "Tour", "First line about [[Budget]]", { contact_ids: ["p1"], labels: ["a", "b"], pending_sync: true })], duplicates: new Set(), onOpen: () => {} });
  assert.match(rows, /Tour/);
  assert.match(rows, /1 person · 2 tags/);
  assert.match(rows, /Waiting to sync/);
  assert.match(rows, /First line about Budget/);
  assert.match(m.html(m.IdeasEmpty, { canCreate: true, onCreate: () => {} }), /No ideas yet.*New idea/s);
  assert.doesNotMatch(m.html(m.IdeasEmpty, { canCreate: false, onCreate: () => {} }), /New idea/);
  const panel = (canCreate) => m.html(m.IdeaLinksPanel, { outgoing: [{ title: "Missing", key: "missing", targetId: null }], incoming: [], onOpen: () => {}, onCreate: () => {}, canCreate });
  assert.match(panel(true), /Create/);
  assert.doesNotMatch(panel(false), /Create/);
  assert.match(panel(false), /No other idea links here yet/);
});

test("idea text stays out of contact search, AI paths and hard-coded colours; the module is wired with its permission", () => {
  const page = read("app/page.tsx");
  const search = /const contactSearchText = [\s\S]*?\].join\(" "\);/.exec(page)?.[0];
  assert.ok(search, "contactSearchText found");
  assert.doesNotMatch(search, /idea/i);
  assert.match(page, /ideas: "ideas\.view"/);
  assert.match(read("app/more-module.tsx"), /"ideas"/);
  assert.match(read("app/module-registry.ts"), /id: "ideas"[^\n]*permission: "ideas\.view"/);
  for (const file of ["scripts/firebase-bridge.mjs", "app/birthday-module.tsx", "app/holiday-module.tsx", "app/message-generator.tsx", "scripts/contact-timeline.mjs"]) assert.doesNotMatch(read(file), /ideas?[-_]|\/api\/ideas/i, file);
  assert.match(read("app/hermes-chat-module.tsx"), /import \{ Markdown \} from "\.\/markdown"/);
  const css = read("app/globals.css");
  const block = css.slice(css.indexOf("/* Ideas (B-115)"));
  assert.ok(block.length > 100);
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b/i);
  const api = read("firebase-pages/api.ts");
  assert.match(api, /path === "\/api\/ideas" && method === "POST"/);
  assert.match(api, /holdsAll\(await currentPermissions\(\), "ideas\.view", "ideas\.manage"\)/);
});
