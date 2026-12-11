// Search-only folding. Never write this value back to a contact or use it as identity.
const cyrillic: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh",
  щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};
const canonical = (value: unknown) => String(value ?? "").normalize("NFC").trim().toLocaleLowerCase("az");
const stripMarks = (value: string) => /[^\x00-\x7f]/.test(value) ? value.normalize("NFD").replace(/\p{M}/gu, "") : value;
// Every picker folds every contact on every keystroke, so both foldings are memoised per canonical value (bounded).
const foldCache = new Map<string, string>();
const keyCache = new Map<string, string>();
const remember = (cache: Map<string, string>, raw: string, compute: (raw: string) => string) => {
  const cached = cache.get(raw);
  if (cached !== undefined) return cached;
  if (cache.size >= 10000) cache.clear();
  const computed = compute(raw);
  cache.set(raw, computed);
  return computed;
};

const fold = (raw: string) => stripMarks(raw.replace(/[əı]/g, (letter) => letter === "ə" ? "e" : "i")
  .replace(/[а-яё]/g, (letter) => cyrillic[letter] ?? letter)).replace(/\s+/g, " ");

export function normalizeSearch(value: unknown): string {
  return remember(foldCache, canonical(value), fold);
}

// B-049: one phonetic key for Azerbaijani Latin, Russian Cyrillic and English spellings of the same name.
// The key merges what the three spellings render differently: ə/a/e, q/g/k/h/ğ, c/j/zh/дж, x/kh, ş/sh, ç/ch,
// y/i/й, "i" between vowels (Quliyev/Кулиев) and doubled letters (Məmmədov/Мамедов).
const phoneticCyrillic: Record<string, string> = {
  ...cyrillic, й: "i", ы: "i", ж: "j", х: "kh", ё: "yo", ю: "yu", я: "ya",
};
const phoneticLatin: Record<string, string> = {
  dzh: "j", dj: "j", zh: "j", ch: "ch", sh: "sh", kh: "kh", gh: "k", ph: "f",
  ş: "sh", ç: "ch", ğ: "k", g: "k", h: "k", q: "k", x: "kh", c: "j", j: "j", w: "v", ü: "u", ö: "o", ı: "i",
};
const key = (raw: string) => stripMarks(raw
  .replace(/дж/g, "j").replace(/[а-яё]/g, (letter) => phoneticCyrillic[letter] ?? letter)
  .replace(/dzh|dj|zh|ch|sh|kh|gh|ph|[şçğghqxcjwüöı]/g, (part) => phoneticLatin[part] ?? part)
  .replace(/[yeə]/g, (letter) => letter === "y" ? "i" : "a"))
  .replace(/([aou])i(?=[aou])/g, "$1").replace(/(.)\1+/g, "$1").replace(/\s+/g, " ");

export function searchKey(value: unknown): string {
  return remember(keyCache, canonical(value), key);
}

/** True when `value` contains `query` by exact, folded or phonetic spelling; an empty query matches everything. */
export function searchMatches(value: unknown, query: unknown): boolean {
  const needle = normalizeSearch(query);
  if (!needle) return true;
  const raw = canonical(value);
  if (remember(foldCache, raw, fold).includes(needle)) return true;
  const keyNeedle = searchKey(query);
  return keyNeedle.length > 0 && remember(keyCache, raw, key).includes(keyNeedle);
}

export function searchRank(value: unknown, query: unknown): number {
  const exact = canonical(value), needle = canonical(query);
  if (!needle || exact === needle) return 0;
  if (exact.startsWith(needle)) return 1;
  if (exact.includes(needle)) return 2;
  const folded = normalizeSearch(value), foldedNeedle = normalizeSearch(query);
  const phonetic = searchKey(value), keyNeedle = searchKey(query);
  if (folded === foldedNeedle || (keyNeedle && phonetic === keyNeedle)) return 3;
  if (folded.startsWith(foldedNeedle) || (keyNeedle && phonetic.startsWith(keyNeedle))) return 4;
  return folded.includes(foldedNeedle) || (keyNeedle && phonetic.includes(keyNeedle)) ? 5 : 6;
}
