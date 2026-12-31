import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
const source = readFileSync(new URL("../app/search.tsx", import.meta.url), "utf8");
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
const { normalizeSearch, searchKey, searchMatches, searchRank } = await import(`data:text/javascript;base64,${Buffer.from(code).toString("base64")}`);

test("search folds Azerbaijani and Turkish without changing saved names", () => {
  const names = ["Vüsal", "İsmayıl", "Məmmədov", "IŞIK", "Gökçe"];
  assert.deepEqual(names.map(normalizeSearch), ["vusal", "ismayil", "memmedov", "isik", "gokce"]);
  assert.equal(names[0], "Vüsal");
  assert.equal(normalizeSearch("I\u0307smayıl"), normalizeSearch("İsmayıl"));
});
test("Cyrillic searches support original and Latin input", () => {
  assert.equal(normalizeSearch("Вусал"), normalizeSearch("Vusal"));
  assert.equal(normalizeSearch("Елена"), normalizeSearch("Elena"));
  assert.equal(normalizeSearch("Шамиль"), normalizeSearch("Shamil"));
});
test("original spelling ranks before approximate matches", () => {
  const names = ["Vusal", "Вусал", "Vüsal", "Vüsal Əliyev"];
  assert.equal([...names].sort((a, b) => searchRank(a, "Vüsal") - searchRank(b, "Vüsal"))[0], "Vüsal");
  assert.equal(searchRank("Unrelated", "Vüsal"), 6);
  assert.equal(normalizeSearch(null), "");
});

// B-049: Azerbaijani Latin, Russian Cyrillic and English spellings find each other (audit B3 N-U1), in both directions.
const spellings = [
  ["Əli Məmmədov", ["Ali", "Али", "Mammadov", "Мамедов", "Ali Mammadov", "Eli Mamedov", "Əli", "Məmmədov"]],
  ["Şamil Quliyev", ["Шамиль", "Guliyev", "Кулиев", "Shamil", "Гулиев", "Şamil", "Quliyev", "Shamil Guliyev"]],
  ["Jalə Hüseynova", ["Jale", "Гусейнова", "Huseynova", "Jala", "Jalə", "Hüseynova", "Jale Huseynova"]],
  ["Ali Mammadov", ["Əli", "Məmmədov", "Али Мамедов"]],
  ["Шамиль Кулиев", ["Şamil", "Quliyev", "Shamil Guliyev"]],
  ["Jale Huseynova", ["Jalə", "Hüseynova", "Гусейнова"]],
];
test("every spelling pair matches in both directions and saved values never change", () => {
  for (const [name, queries] of spellings) {
    const saved = name;
    for (const query of queries) assert.ok(searchMatches(name, query), `${name} <- ${query}`);
    assert.equal(name, saved);
  }
  assert.equal(searchMatches("Şamil Quliyev", "Mammadov"), false);
  assert.equal(searchMatches("Jalə Hüseynova", "Quliyev"), false);
  assert.equal(searchMatches("anything", ""), true);
  assert.equal(searchMatches("anything", "ь"), true); // folds to an empty query
  assert.equal(searchMatches("Şamil Quliyev", "zzz"), false);
  assert.equal(searchKey("Məmmədov"), searchKey("Мамедов"));
  assert.equal(searchKey("Xalid Cəfərov"), searchKey("Халид Джафаров"));
  assert.equal(searchKey("Aydın Ağayev"), searchKey("Айдын Агаев"));
  assert.equal(normalizeSearch("Məmmədov"), "memmedov");
});
test("exact spelling still ranks before folded and phonetic matches", () => {
  const names = ["Ali Mammadov", "Əli Məmmədov", "Али Мамедов", "Alim Əliyev"];
  const ranked = [...names].sort((a, b) => searchRank(a, "Əli Məmmədov") - searchRank(b, "Əli Məmmədov"));
  assert.equal(ranked[0], "Əli Məmmədov");
  assert.equal(searchRank("Əli Məmmədov", "Ali"), 4);
  assert.equal(searchRank("Alim Əliyev", "Əli"), 2);
  assert.equal(searchRank("Kamal Aliyev", "Əli"), 5);
  assert.equal(searchRank("Unrelated", "Əli"), 6);
});
test("3,000 synthetic contacts filter in under 50 ms", () => {
  const first = ["Əli", "Şamil", "Jalə", "Vüsal", "Elena", "Шамиль", "Aydın", "Xalid", "Gülnarə", "Rəşad"];
  const last = ["Məmmədov", "Quliyev", "Hüseynova", "Əliyev", "Кулиев", "Ağayev", "Cəfərov", "Hacıyev", "İsmayılova", "Nəbiyev"];
  const contacts = Array.from({ length: 3000 }, (_, index) => ({ name: `${first[index % 10]} ${last[Math.floor(index / 10) % 10]} ${index}`, organization: `Org ${index % 37}` }));
  searchMatches(contacts[0].name, "warm-up");
  const started = performance.now();
  const hits = contacts.filter((contact) => searchMatches(`${contact.name} ${contact.organization}`, "Mamedov"));
  const elapsed = performance.now() - started;
  assert.ok(hits.length >= 300, String(hits.length));
  assert.ok(elapsed < 50, `${elapsed.toFixed(1)} ms`);
  const again = performance.now();
  contacts.filter((contact) => searchMatches(`${contact.name} ${contact.organization}`, "Кулиев"));
  assert.ok(performance.now() - again < 50);
});
test("every people picker uses the shared matcher and long names wrap on a phone", () => {
  for (const file of ["page", "osint-module", "people-graph", "meetings-module", "duplicates-module", "meeting-lists", "all-connections-graph", "canva-module", "followups-module", "message-generator"]) {
    assert.ok(readFileSync(new URL(`../app/${file}.tsx`, import.meta.url), "utf8").includes("searchMatches("), file);
  }
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const rule = css.match(/\.contact-card-main h2 \{[^}]*\}/)[0];
  assert.ok(rule.includes("overflow-wrap:anywhere") && !rule.includes("nowrap"), rule);
});
