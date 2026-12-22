// Reading the answer letter out of a model's reply, for the benchmark (scripts/bench.ts).
// Every prompt asks for a last line "Answer: X"; the fallbacks catch the common ways
// models phrase it anyway. Returns undefined when no single letter can be read.

/** Every letter an item can use: GPQA has four options, SuperGPQA (round 2) ten. */
export const ALL_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;
export type Letter = (typeof ALL_LETTERS)[number];
/** GPQA's letters, the default: with them every pattern is exactly the one round 1 froze. */
export const LETTERS: readonly Letter[] = ALL_LETTERS.slice(0, 4);

interface Patterns {
  letters: readonly Letter[];
  /** More than four letters: "A" and "I" are also words, so stricter reading (see `accepts`). */
  strict: boolean;
  explicit: RegExp;
  is: RegExp;
  option: RegExp;
  bare: RegExp;
  decisionOption: RegExp;
  decisionVerb: RegExp;
  boldLast: RegExp;
  boldFirst: RegExp;
}

const cache = new Map<string, Patterns>();

function patternsFor(letters: readonly Letter[]): Patterns {
  const id = letters.join('');
  const hit = cache.get(id);
  if (hit) return hit;
  const cls = `[${id}]`;
  const L = `(${cls})`;
  const p: Patterns = {
    letters,
    strict: letters.length > 4,
    // "Answer: C", "**Answer:** (C)", "Final answer: C", "Answer - C", "ANSWER: [C]"
    explicit: new RegExp(`answer\\s*\\**\\s*(?:is)?\\s*\\**\\s*[:：=\\-–—]\\s*\\**\\s*[\\(\\[]?\\s*${L}\\s*[\\)\\]]?(?![A-Za-z0-9])`, 'gi'),
    // "the answer is C", "the correct answer is (C)", "my answer is option C"
    is: new RegExp(`[Aa]nswer\\s+(?:is|would be|remains|stays|should be)\\s*:?\\s*\\**\\s*(?:[Oo]ption|[Cc]hoice)?\\s*[\\(\\[]?\\s*${L}\\s*[\\)\\]]?(?![A-Za-z0-9])`, 'g'),
    // "I go with option C", "choose (C)", "pick C" (only as a last resort)
    option: new RegExp(`(?:[Oo]ption|[Cc]hoice|[Gg]o with|[Cc]hoose|[Pp]ick|[Ss]elect|[Vv]ote for)\\s*:?\\s*\\**\\s*[\\(\\[]?\\s*${L}\\s*[\\)\\]]?(?![A-Za-z0-9])`, 'g'),
    bare: new RegExp(`^[\\*\\(\\[\\s]*${L}[\\*\\)\\]\\.\\s]*$`, 'i'),
    decisionOption: new RegExp(`\\b[Oo]ption\\s+(?:is\\s+)?\\**[\\(\\[]?${L}[\\)\\]]?\\**(?![A-Za-z0-9])`, 'g'),
    decisionVerb: new RegExp(
      `\\b(?:[Rr]ecommends?|[Aa]dopts?|[Rr]ecommendation is|[Cc]onverged on|[Ss]ettled on|[Aa]greed on|[Aa]grees on|[Gg]oes with|[Cc]hose|[Cc]hoose|[Ss]elect|[Pp]ick|is)\\s*:?\\s+(?:[Oo]ption\\s+)?\\**[\\(\\[]?${L}[\\)\\]]?\\**(?=[\\s,.:;)*]|$)`,
      'g',
    ),
    // A bold letter in the last line: "Hence the intended choice is **B**.", "**(C)**", "**D.**"
    boldLast: new RegExp(`\\*\\*\\s*[\\(\\[]?${L}[\\)\\]]?\\.?\\s*\\*\\*`, 'g'),
    // A reply that opens with a bold letter: "**D) Recursively enumerable …**", "**(B)**", "**C.** Because…"
    boldFirst: new RegExp(`^\\*\\*\\s*[\\(\\[]?${L}(?:[\\)\\]\\.:]|\\s*\\*\\*)`),
  };
  cache.set(id, p);
  return p;
}

/**
 * With more than four letters, a match counts only when the letter is a capital, and an "A"
 * or "I" not when a lower-case word or an apostrophe follows it ("Answer: I think…", "Answer:
 * a proton"). With GPQA's four letters every match counts, as round 1 froze it.
 */
function accepts(p: Patterns, m: RegExpExecArray, text: string): boolean {
  if (!p.strict) return true;
  const letter = m[1];
  if (letter !== letter.toUpperCase()) return false;
  if (letter !== 'A' && letter !== 'I') return true;
  // "(A) because…" is a letter; "A proton…" and "I think…" are words.
  if (/[\)\]]\**$/.test(m[0])) return true;
  return !/^\s*(?:['’]|\s[a-z])/.test(text.slice(m.index + m[0].length));
}

function lastMatch(p: Patterns, re: RegExp, text: string): Letter | undefined {
  let found: Letter | undefined;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) if (accepts(p, m, text)) found = m[1].toUpperCase() as Letter;
  return found;
}

/** The answer letter a reply commits to: the last explicit "Answer: X" wins. */
export function extractAnswer(text: string, letters: readonly Letter[] = LETTERS): Letter | undefined {
  if (!text) return undefined;
  const p = patternsFor(letters);
  const t = text.replace(/\r\n/g, '\n');
  const explicit = lastMatch(p, p.explicit, t);
  if (explicit) return explicit;
  const is = lastMatch(p, p.is, t);
  if (is) return is;
  // A reply whose last line is just a letter, e.g. "(C)" or "**C**".
  const lastLine = t.trim().split('\n').pop()?.trim() ?? '';
  const bare = p.bare.exec(lastLine);
  if (bare && (!p.strict || bare[1] === bare[1].toUpperCase())) return bare[1].toUpperCase() as Letter;
  const option = lastMatch(p, p.option, t);
  if (option) return option;
  // Last resort (added for round 2, 2026-12-21): exactly one bold letter in the last line.
  // It runs only when nothing above read a letter, so earlier readings never change.
  const bold = new Set<Letter>();
  p.boldLast.lastIndex = 0;
  for (let m = p.boldLast.exec(lastLine); m; m = p.boldLast.exec(lastLine)) {
    if (!p.strict || m[1] === m[1].toUpperCase()) bold.add(m[1].toUpperCase() as Letter);
  }
  if (bold.size === 1) return [...bold][0];
  if (bold.size > 1) return undefined;
  // Then (added at the official benchmark's freeze, 2026-12-21): a reply that opens with a
  // single bold letter and gives none anywhere else that the rules above read.
  const firstLine = t.trim().split('\n')[0].trim();
  const first = p.boldFirst.exec(firstLine);
  if (first && (!p.strict || first[1] === first[1].toUpperCase()) && accepts(p, first, firstLine)) return first[1].toUpperCase() as Letter;
  return undefined;
}

/**
 * The answer a chair's conclusion gives. An explicit "Answer: X" wins; otherwise only the
 * Decision section is read, since the rest of a conclusion discusses (and rules out) other
 * options: "recommends option C", "Leading option is C", "converged on D". Undefined when
 * the Decision section names no single letter; the caller then falls back to the vote.
 */
export function extractDecision(text: string, letters: readonly Letter[] = LETTERS): Letter | undefined {
  if (!text) return undefined;
  const p = patternsFor(letters);
  const t = text.replace(/\r\n/g, '\n');
  const explicit = lastMatch(p, p.explicit, t);
  if (explicit) return explicit;
  const section = /##\s*Decision\s*\n([\s\S]*?)(?=\n##\s|$)/i.exec(t)?.[1] ?? '';
  if (!section.trim()) return undefined;
  for (const re of [p.is, p.decisionOption, p.decisionVerb]) {
    re.lastIndex = 0;
    const found = new Set<Letter>();
    for (let m = re.exec(section); m; m = re.exec(section)) if (accepts(p, m, section)) found.add(m[1].toUpperCase() as Letter);
    if (found.size === 1) return [...found][0];
    if (found.size > 1) return undefined;
  }
  return undefined;
}

/**
 * The most common answer. Ties go to the first answer in `tieBreak` order that is among
 * the tied (pass, e.g., the chair's answer first); undefined when nobody answered.
 */
export function plurality(answers: (Letter | undefined)[], tieBreak: (Letter | undefined)[] = []): Letter | undefined {
  const counts = new Map<Letter, number>();
  for (const a of answers) if (a) counts.set(a, (counts.get(a) ?? 0) + 1);
  if (!counts.size) return undefined;
  const top = Math.max(...counts.values());
  const tied = [...counts.entries()].filter(([, n]) => n === top).map(([a]) => a);
  if (tied.length === 1) return tied[0];
  for (const t of tieBreak) if (t && tied.includes(t)) return t;
  return tied.sort()[0];
}

/** Share of member pairs that gave the same letter (a pair with a missing answer counts as disagreeing). */
export function pairAgreement(answers: (Letter | undefined)[]): number | undefined {
  if (answers.length < 2) return undefined;
  let same = 0;
  let pairs = 0;
  for (let i = 0; i < answers.length; i++) {
    for (let j = i + 1; j < answers.length; j++) {
      pairs++;
      if (answers[i] && answers[i] === answers[j]) same++;
    }
  }
  return same / pairs;
}
