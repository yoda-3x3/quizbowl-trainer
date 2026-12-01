/**
 * Text utilities shared by the Research tools: normalization, tokenizing,
 * stopwords, n-grams, sentence/clue splitting and answerline handling.
 *
 * Everything here is pure and synchronous so the analysis functions built on
 * top of it can be tested against recorded QB Reader responses.
 */

/** Common English function words plus quizbowl boilerplate ("for 10 points, name this"). */
export const STOPWORDS: ReadonlySet<string> = new Set(
  (
    'a about above after again against all also although am among an and any are as at be because been before ' +
    'being below between both but by can could did do does doing down during each either else ever every few ' +
    'for from further had has have having he her here hers herself him himself his how however i if in into is ' +
    'it its itself just least less like may me might more most much must my myself near neither no nor not now ' +
    'of off on once one only onto or other our ours ourselves out over own per same she should since so some ' +
    'such than that the their theirs them themselves then there these they this those though through thus to ' +
    'too toward towards under until up upon us very via was we were what when where whereas whether which ' +
    'while who whom whose why will with within without would yet you your yours ' +
    // Quizbowl boilerplate.
    'points point 10 ten fifteen 15 name identify give answer following title titular describe described ' +
    'man woman people figure work works thing things called named known term use used using another later ' +
    'first second third two three many several often way ways part parts us de la le el des del di du von van'
  ).split(' '),
);

/** Strips HTML tags and collapses whitespace. */
export function stripTags(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    // A tag replaced by a space must not leave "Prince ]".
    .replace(/\s+([\]),.;:!?])/g, '$1')
    .trim();
}

/**
 * Lowercases, folds diacritics and curly quotes, and replaces punctuation
 * with spaces. Apostrophes inside words are dropped so "Yorick's" and
 * "Yoricks" normalize alike.
 */
export function normalize(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‘’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Normalized tokens. */
export function tokenize(text: string): string[] {
  const n = normalize(text);
  return n === '' ? [] : n.split(' ');
}

export function isStopword(token: string): boolean {
  return STOPWORDS.has(token) || token.length < 2;
}

/** Tokens that carry content: no stopwords, no one-letter tokens. */
export function contentWords(text: string): string[] {
  return tokenize(text).filter((t) => !isStopword(t));
}

/** Plain n-grams over a token list, joined with single spaces. */
export function ngrams(tokens: readonly string[], n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i + n <= tokens.length; i++) out.push(tokens.slice(i, i + n).join(' '));
  return out;
}

/**
 * Content n-grams with their start index: both ends must be content words,
 * so "flagon of rhenish" counts but "of the" or "this character" does not.
 * Every token in between may be anything.
 */
export function contentNgrams(
  tokens: readonly string[],
  minN: number,
  maxN: number,
): { gram: string; start: number }[] {
  const out: { gram: string; start: number }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const first = tokens[i];
    if (first === undefined || isStopword(first)) continue;
    for (let n = minN; n <= maxN && i + n <= tokens.length; n++) {
      const last = tokens[i + n - 1];
      if (last === undefined || isStopword(last)) continue;
      out.push({ gram: tokens.slice(i, i + n).join(' '), start: i });
    }
  }
  return out;
}

/**
 * Removes the "(*)" power mark, "(#)" buzz marks and pronunciation guides,
 * whether bracketed ([“fines”]) or in quoted parentheses (("KRIS-tay")).
 */
export function cleanQuestion(text: string): string {
  return text
    .replace(/\(\*\)|\(#\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\(\s*["“][^)"”]*["”]\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'st', 'mt', 'jr', 'sr', 'vs', 'no', 'vol', 'op', 'ca', 'c', 'fl', 'e.g', 'i.e',
  'gen', 'col', 'lt', 'gov', 'sen', 'rep', 'rev', 'prof', 'ft', 'pp', 'fig', 'al', 'etc',
]);

function insideQuote(text: string): boolean {
  const straight = (text.match(/"/g) ?? []).length;
  const open = (text.match(/“/g) ?? []).length;
  const close = (text.match(/”/g) ?? []).length;
  return straight % 2 === 1 || open > close;
}

/**
 * Splits prose into sentences. Handles initials ("J. R. R. Tolkien"),
 * common abbreviations ("St. Petersburg", "Op. 27") and closing quotes after
 * the full stop.
 */
export function splitSentences(text: string): string[] {
  const src = text.replace(/\s+/g, ' ').trim();
  if (src === '') return [];
  const out: string[] = [];
  let start = 0;
  const re = /[.!?]["”’')\]]*\s+(?=["“‘(]?[A-Z0-9])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const end = m.index + 1;
    const before = src.slice(start, end);
    const lastWord = /([A-Za-z.]+)\.$/.exec(before)?.[1] ?? '';
    const bare = lastWord.replace(/\.$/, '').toLowerCase();
    // A single capital letter is an initial; a known abbreviation is not a sentence end.
    if (/^[A-Z]$/.test(lastWord) || ABBREVIATIONS.has(bare)) continue;
    const sentence = src.slice(start, m.index + m[0].length).trim();
    // A "?" or "!" inside an open quotation does not end the sentence.
    if (insideQuote(sentence)) continue;
    if (sentence) out.push(sentence);
    start = m.index + m[0].length;
  }
  const tail = src.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

export interface Clue {
  text: string;
  /** True for the "For 10 points, name this..." giveaway. */
  giveaway: boolean;
}

/** Splits a tossup into clues: one per sentence, with the giveaway tagged. */
export function splitClues(question: string): Clue[] {
  return splitSentences(cleanQuestion(stripTags(question))).map((text) => ({
    text,
    giveaway: /\bfor\s+(10|ten|15|fifteen|20|twenty)\s+points\b/i.test(text) || /\bftp\b/i.test(text),
  }));
}

/** The giveaway sentence of a tossup, or its last sentence when unmarked. */
export function giveawayOf(question: string): string {
  const clues = splitClues(question);
  const marked = clues.filter((c) => c.giveaway);
  return (marked[marked.length - 1] ?? clues[clues.length - 1])?.text ?? '';
}

/**
 * The text after the power mark, or the last third of the question when it
 * has none. Late clues are where buzzwords live.
 */
export function lateText(questionSanitized: string): string {
  const i = questionSanitized.indexOf('(*)');
  if (i >= 0) return questionSanitized.slice(i + 3);
  const words = questionSanitized.split(/\s+/);
  return words.slice(Math.floor((words.length * 2) / 3)).join(' ');
}

/**
 * The required part of an answerline: everything before the first bracket
 * or parenthetical. "Prince Hamlet [or Hamlet]" → "Prince Hamlet".
 */
export function primaryAnswer(answerSanitized: string): string {
  const cut = answerSanitized.split(/[[(<{]/)[0] ?? answerSanitized;
  return cut.replace(/\s+/g, ' ').replace(/[\s,;:]+$/, '').trim() || answerSanitized.trim();
}

/** A stable grouping key for an answer: normalized primary answer, no leading article. */
export function answerKey(answer: string): string {
  return normalize(primaryAnswer(answer)).replace(/^(the|a|an) /, '');
}

/**
 * Whether an answerline is for the searched answer: every token of the query
 * appears in the answerline's primary answer. "hamlet" matches "Prince
 * Hamlet" but not "Yorick [or Hamlet's skull]".
 */
export function answerMatches(answerSanitized: string, query: string): boolean {
  const want = tokenize(query).filter((t) => !['the', 'a', 'an'].includes(t));
  if (want.length === 0) return false;
  const have = new Set(tokenize(primaryAnswer(answerSanitized)));
  return want.every((t) => have.has(t));
}

/**
 * Where a phrase first appears in a text, as a fraction of the text's length
 * in tokens (0 = first word, 1 = last). null when absent.
 */
export function phrasePosition(text: string, phrase: string): number | null {
  const hay = tokenize(cleanQuestion(text));
  const needle = tokenize(phrase);
  if (needle.length === 0 || hay.length === 0) return null;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return hay.length <= 1 ? 0 : i / (hay.length - 1);
  }
  return null;
}

export type PositionBand = 'early' | 'middle' | 'late';

/** Early (first 40%), middle, late (last 30%). */
export function positionBand(fraction: number): PositionBand {
  if (fraction < 0.4) return 'early';
  if (fraction < 0.7) return 'middle';
  return 'late';
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const hi = s[mid] as number;
  return s.length % 2 === 1 ? hi : ((s[mid - 1] as number) + hi) / 2;
}

/** Escapes a string for use inside a regular expression. */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}
