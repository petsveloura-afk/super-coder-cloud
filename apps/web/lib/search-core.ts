/**
 * Smart text matching (pure, unit-tested; additive). Used by the Ctrl+K quick actions and the phone menu's module finder.
 *
 * What it understands that a plain `includes` does not:
 *  - Hebrew: niqqud / cantillation, final letters (ם = מ), maqaf, quote marks inside acronyms (מע"מ = מעמ);
 *  - Arabic: tashkeel, tatweel, alef / yaa / taa-marbuta spelling variants, Arabic-Indic digits;
 *  - Latin: case and accents;
 *  - Hebrew one- and two-letter prefixes ("החשבוניות" finds "חשבונית"-style entries, "לקוחות" ← "ללקוחות");
 *  - small typos (one wrong / missing / doubled / swapped letter) for words of 4+ letters.
 * Everything is deterministic and runs in the browser, the edge and the server alike.
 */

const HE_FINAL: Record<string, string> = { "ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ" };
const AR_MAP: Record<string, string> = { "أ": "ا", "إ": "ا", "آ": "ا", "ٱ": "ا", "ى": "ي", "ة": "ه", "ؤ": "و", "ئ": "ي" };

/** Canonical form of a string for comparison: lower-case, no marks / quotes / punctuation, spelling variants folded. */
export function normalizeSearch(input: string): string {
  let s = String(input ?? "");
  s = s.replace(/\u05BE/g, " "); // maqaf joins two words
  s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); // Latin accents
  s = s.replace(/[\u0591-\u05C7]/g, ""); // niqqud + cantillation
  s = s.replace(/[\u064B-\u065F\u0670\u0640]/g, ""); // tashkeel + tatweel
  s = s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660)); // Arabic-Indic digits
  s = s.toLowerCase();
  s = s.replace(/["'`´‘’“”״׳]/g, ""); // quotes / geresh / gershayim (מע"מ → מעמ)
  s = s.replace(/[ךםןףץ]/g, (c) => HE_FINAL[c]!);
  s = s.replace(/[أإآٱىةؤئ]/g, (c) => AR_MAP[c]!);
  s = s.replace(/[^\p{L}\p{N}\s]/gu, " "); // other punctuation separates words
  return s.replace(/\s+/g, " ").trim();
}

const HE_PREFIX_1 = new Set(["ה", "ו", "ב", "כ", "ל", "מ", "ש"]);
const HE_PREFIX_2 = new Set(["וה", "מה", "שה", "בה", "לה", "כש", "של", "וב", "ול", "ומ", "וש", "כה"]);
const isHebrew = (w: string) => /^[\u05D0-\u05EA]+$/.test(w);

/** a word plus what is left after a Hebrew one- or two-letter prefix (only when a real stem of 3+ letters remains) */
export function wordVariants(word: string): string[] {
  const out = [word];
  if (!isHebrew(word)) return out;
  if (word.length >= 4 && HE_PREFIX_1.has(word[0]!)) out.push(word.slice(1));
  if (word.length >= 5 && HE_PREFIX_2.has(word.slice(0, 2))) out.push(word.slice(2));
  return out;
}

/** optimal-string-alignment distance (insert / delete / replace / swap of neighbours), early exit above `max` */
export function editDistance(a: string, b: string, max = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2: number[] = [];
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (prev2[j - 2] ?? Infinity) + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    for (let j = 0; j <= b.length; j++) prev2[j] = prev[j]!;
    prev = cur;
  }
  return prev[b.length]!;
}

/** how well a (normalized) query token fits a (normalized) text word: 0 none, 3 prefix, 2 contained, 1 typo-close */
function tokenFit(token: string, word: string, fuzzy: boolean): number {
  for (const v of wordVariants(token)) {
    if (word.startsWith(v)) return 3;
  }
  for (const v of wordVariants(token)) {
    if (v.length >= 2 && word.includes(v)) return 2;
  }
  if (fuzzy && token.length >= 4) {
    const allowed = token.length >= 8 ? 2 : 1;
    for (const v of wordVariants(token)) {
      if (v.length < 4) continue;
      // compare with the start of the word (the user may still be typing) and with the whole word
      if (editDistance(v, word.slice(0, v.length), allowed) <= allowed || editDistance(v, word, allowed) <= allowed) return 1;
    }
  }
  return 0;
}

/**
 * Score of a query against one text (both raw): 0 = no match, otherwise higher is better.
 * 100 exact · 90 starts with · 75 a word starts with · 60 contained · 50 every word found · 25 typo-tolerant.
 */
export function scoreText(query: string, text: string, opts: { fuzzy?: boolean } = {}): number {
  const q = normalizeSearch(query);
  const t = normalizeSearch(text);
  if (!q || !t) return 0;
  if (t === q) return 100;
  if (t.startsWith(q)) return 90;
  const words = t.split(" ");
  if (!q.includes(" ") && words.some((w) => w.startsWith(q))) return 75;
  if (t.includes(q)) return 60;
  const qTokens = q.split(" ");
  const fits = qTokens.map((tok) => Math.max(0, ...words.map((w) => tokenFit(tok, w, false))));
  if (fits.every((f) => f > 0)) return 50;
  if (opts.fuzzy !== false) {
    const fz = qTokens.map((tok) => Math.max(0, ...words.map((w) => tokenFit(tok, w, true))));
    if (fz.every((f) => f > 0)) return 25;
  }
  return 0;
}

/** best score of a query against several texts (label, keywords …) */
export function bestScore(query: string, texts: readonly string[], opts: { fuzzy?: boolean } = {}): number {
  let best = 0;
  for (const x of texts) {
    const s = scoreText(query, x, opts);
    if (s > best) best = s;
    if (best === 100) break;
  }
  return best;
}
