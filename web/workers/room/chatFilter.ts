/**
 * Chat message filter. Pure: no storage, no clock, no Worker-only imports,
 * so the client can share it with the Worker (like protocol.ts).
 *
 * filterMessage() cleans a raw chat line and decides its fate:
 *   - whitespace / control characters are tidied, empty and over-long
 *     messages are refused;
 *   - ordinary swear words are masked to their first letter (f***);
 *   - slurs and explicit sexual terms refuse the whole message.
 *
 * Detection works per token, anchored to the whole token, so innocent words
 * that merely contain a bad word (Scunthorpe, class, assess, cocktail) are
 * never hit. It survives the usual evasions: case, leetspeak (0 1 3 4 5 7 @ $),
 * stretched letters (fuuuck) and single separators between single letters
 * (f.u.c.k, f u c k, f-u-c-k, f_u_c_k). URLs are left completely untouched.
 *
 * The word lists are deliberately conservative. Quizbowl chat is full of
 * proper nouns (Moby-Dick, Dick Cheney, Gay-Lussac, Joseph Hooker, George
 * Bush, Fanny Burney, Wang Wei, Lyndon Johnson, Cockcroft, Van Dyke...), so
 * anything with a common innocent reading stays off every list.
 */

export const MAX_CHAT_LEN = 500;

/**
 * Server-side only, intentionally conservative. Masked to the first letter.
 * Each entry also matches with the endings in SWEAR_SUFFIXES (fucking,
 * shitty, bitches, assholes...). Never add words with innocent readings.
 */
export const SWEAR_WORDS: readonly string[] = [
  'fuck',
  'motherfuck',
  'shit',
  'bullshit',
  'horseshit',
  'bitch',
  'asshole',
  'arsehole',
  'cunt',
  'dickhead',
  'cocksucker',
  'wanker',
  'twat',
  'douchebag',
  'jackass',
  'dumbass',
  'bollocks',
];

/** Endings a swear word may carry and still be masked. */
export const SWEAR_SUFFIXES: readonly string[] = [
  's',
  'es',
  'ed',
  'er',
  'ers',
  'ing',
  'in',
  'y',
  'head',
  'heads',
  'face',
  'hole',
  'holes',
  'wit',
];

/**
 * Server-side only, intentionally conservative. Racial, ethnic, homophobic
 * and ableist slurs: any one of these rejects the whole message. Words with
 * a common innocent reading (surnames, archaic science terms, idioms) are
 * deliberately left out.
 */
export const SLUR_WORDS: readonly string[] = [
  'nigger',
  'niggers',
  'nigga',
  'niggas',
  'sandnigger',
  'kike',
  'kikes',
  'spic',
  'spics',
  'wetback',
  'wetbacks',
  'beaner',
  'beaners',
  'gook',
  'gooks',
  'raghead',
  'ragheads',
  'towelhead',
  'towelheads',
  'zipperhead',
  'jigaboo',
  'porchmonkey',
  'paki',
  'pakis',
  'faggot',
  'faggots',
  'fag',
  'fags',
  'tranny',
  'trannies',
  'shemale',
  'retard',
  'retards',
  'spaz',
];

/**
 * Server-side only, intentionally conservative. Explicit sexual terms: any
 * one of these rejects the whole message. Clinical or literary words
 * (sex, anal, pornography, orgasm...) are deliberately left out.
 */
export const EXPLICIT_WORDS: readonly string[] = [
  'porn',
  'porno',
  'pornos',
  'blowjob',
  'blowjobs',
  'handjob',
  'handjobs',
  'rimjob',
  'cumshot',
  'cumshots',
  'creampie',
  'gangbang',
  'bukkake',
  'dildo',
  'dildos',
  'jizz',
  'milf',
  'milfs',
  'hentai',
];

/** http(s) URLs and bare www. hosts. Global: use with matchAll / replace. */
export const LINK_RE = /\bhttps?:\/\/[^\s<>"]+|\bwww\.[^\s<>"]+/gi;

export type FilterResult =
  | { ok: true; body: string }
  | { ok: false; reason: 'empty' | 'too_long' | 'blocked_language' };

/* ------------------------------------------------------------------ */

/** Leetspeak each letter may be written as. */
const LEET: Record<string, string> = {
  a: 'a4@',
  e: 'e3',
  i: 'i1',
  l: 'l1',
  o: 'o0',
  s: 's5$',
  t: 't7',
};

const escapeClass = (chars: string): string => chars.replace(/[\\\]^-]/g, '\\$&');

/** One letter, any leet form, repeated any number of times. */
function letterPattern(ch: string): string {
  return `[${escapeClass(LEET[ch] ?? ch)}]+`;
}

function wordPattern(word: string): string {
  return [...word.toLowerCase()].map(letterPattern).join('');
}

function suffixPattern(suffix: string): string {
  return [...suffix].map(letterPattern).join('');
}

const SWEAR_RE = new RegExp(
  `^(?:${SWEAR_WORDS.map(wordPattern).join('|')})(?:${SWEAR_SUFFIXES.map(suffixPattern).join('|')})?$`,
);
const BLOCKED_RE = new RegExp(`^(?:${[...SLUR_WORDS, ...EXPLICIT_WORDS].map(wordPattern).join('|')})$`);

const TOKEN_CHAR = 'A-Za-z0-9@$';
/**
 * Either a run of 3+ single characters joined by single separators
 * ("f.u.c.k", "f u c k") or an ordinary token.
 */
const TOKEN_RE = new RegExp(
  `(?<![${TOKEN_CHAR}])(?:[${TOKEN_CHAR}][ ._-]){2,}[${TOKEN_CHAR}](?![${TOKEN_CHAR}])|[${TOKEN_CHAR}]+`,
  'g',
);

function clean(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F​-‍⁠﻿]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Trim a trailing punctuation mark a URL picked up from the sentence. */
function trimLink(url: string): string {
  let out = url.replace(/[.,!?;:'"\]]+$/, '');
  // Drop trailing ')' only when it is unbalanced (keeps Wikipedia links).
  while (out.endsWith(')') && (out.match(/\(/g)?.length ?? 0) < (out.match(/\)/g)?.length ?? 0)) {
    out = out.slice(0, -1).replace(/[.,!?;:'"\]]+$/, '');
  }
  return out;
}

function linkSpans(body: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const m of body.matchAll(new RegExp(LINK_RE.source, LINK_RE.flags))) {
    const start = m.index ?? 0;
    spans.push([start, start + trimLink(m[0]).length]);
  }
  return spans;
}

export function extractLinks(body: string): string[] {
  const links: string[] = [];
  for (const m of body.matchAll(new RegExp(LINK_RE.source, LINK_RE.flags))) {
    const link = trimLink(m[0]);
    if (link.length > 4) links.push(link);
  }
  return links;
}

export function filterMessage(raw: string): FilterResult {
  const body = clean(raw);
  if (body.length === 0) return { ok: false, reason: 'empty' };
  if (body.length > MAX_CHAT_LEN) return { ok: false, reason: 'too_long' };

  const links = linkSpans(body);
  const inLink = (start: number, end: number) => links.some(([s, e]) => start < e && end > s);

  const masks: Array<[number, number]> = [];
  for (const m of body.matchAll(TOKEN_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (inLink(start, end)) continue;
    const norm = m[0].toLowerCase().replace(/[ ._-]/g, '');
    if (BLOCKED_RE.test(norm)) return { ok: false, reason: 'blocked_language' };
    if (SWEAR_RE.test(norm)) masks.push([start, end]);
  }
  if (masks.length === 0) return { ok: true, body };

  let out = '';
  let pos = 0;
  for (const [start, end] of masks) {
    out += body.slice(pos, start + 1) + '*'.repeat(end - start - 1);
    pos = end;
  }
  out += body.slice(pos);
  return { ok: true, body: out };
}
