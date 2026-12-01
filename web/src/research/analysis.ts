/**
 * Pure analysis behind the Research tools. Every function takes already
 * fetched tossups (or attempt events) and returns plain data, so the screens
 * stay thin and everything here is tested against recorded QB Reader
 * responses.
 */

import type { AttemptEvent, Category, Tossup } from '../types';
import {
  answerKey,
  answerMatches,
  cleanQuestion,
  contentNgrams,
  contentWords,
  escapeRegex,
  giveawayOf,
  isStopword,
  lateText,
  median,
  phrasePosition,
  positionBand,
  primaryAnswer,
  splitClues,
  splitSentences,
  stripTags,
  tokenize,
  type PositionBand,
} from './text';

// ---------------------------------------------------------------------------
// Shared: recurring phrases across a set of tossups
// ---------------------------------------------------------------------------

export interface PhraseStat {
  phrase: string;
  /** Tossups containing the phrase. */
  count: number;
  /** count / tossups considered. */
  share: number;
  /** Mean first-occurrence position, 0 = first word, 1 = last. */
  meanPosition: number;
  band: PositionBand;
  /** The sentence it came from, in the first tossup that has it. */
  example: string;
}

interface PhraseOptions {
  minN?: number;
  maxN?: number;
  /** Minimum tossups a phrase must recur in. */
  minCount?: number;
  /** Tokens to leave out (usually the answer's own words). */
  exclude?: ReadonlySet<string>;
  limit?: number;
}

function sentenceContaining(text: string, phrase: string): string {
  const sentences = splitSentences(text);
  return sentences.find((s) => phrasePosition(s, phrase) !== null) ?? '';
}

/**
 * Phrases (2-4 word n-grams with content words at both ends) that recur
 * across `texts`, counted once per text. A shorter phrase is dropped when a
 * longer one containing it recurs just as often, so "flagon of rhenish" wins
 * over "flagon".
 */
export function recurringPhrases(texts: readonly string[], opts: PhraseOptions = {}): PhraseStat[] {
  const minN = opts.minN ?? 2;
  const maxN = opts.maxN ?? 4;
  const minCount = opts.minCount ?? 2;
  const exclude = opts.exclude ?? new Set<string>();
  const stats = new Map<string, { count: number; posSum: number; example: string }>();

  for (const raw of texts) {
    const text = cleanQuestion(raw);
    // N-grams never cross a sentence boundary; positions are over the whole text.
    const sentences = splitSentences(text).map(tokenize);
    const total = sentences.reduce((s, toks) => s + toks.length, 0);
    if (total === 0) continue;
    const grams: { gram: string; start: number }[] = [];
    let base = 0;
    for (const toks of sentences) {
      for (const g of contentNgrams(toks, minN, maxN)) grams.push({ gram: g.gram, start: base + g.start });
      base += toks.length;
    }
    const seen = new Set<string>();
    for (const { gram, start } of grams) {
      if (seen.has(gram)) continue;
      if (gram.split(' ').some((t) => exclude.has(t))) continue;
      seen.add(gram);
      const pos = total <= 1 ? 0 : start / (total - 1);
      const s = stats.get(gram);
      if (s) {
        s.count++;
        s.posSum += pos;
      } else {
        stats.set(gram, { count: 1, posSum: pos, example: text });
      }
    }
  }

  const n = texts.length || 1;
  let rows: PhraseStat[] = [...stats.entries()]
    .filter(([, s]) => s.count >= minCount)
    .map(([phrase, s]) => {
      const meanPosition = s.posSum / s.count;
      return {
        phrase,
        count: s.count,
        share: s.count / n,
        meanPosition,
        band: positionBand(meanPosition),
        example: s.example,
      };
    });

  // Subsumption: drop a phrase if a longer phrase containing it has the same count.
  const byCount = new Map<number, string[]>();
  for (const r of rows) byCount.set(r.count, [...(byCount.get(r.count) ?? []), r.phrase]);
  rows = rows.filter((r) => {
    const peers = byCount.get(r.count) ?? [];
    return !peers.some(
      (p) => p !== r.phrase && p.length > r.phrase.length && ` ${p} `.includes(` ${r.phrase} `),
    );
  });

  rows.sort(
    (a, b) =>
      b.count - a.count ||
      b.phrase.split(' ').length - a.phrase.split(' ').length ||
      a.phrase.localeCompare(b.phrase),
  );
  const limited = rows.slice(0, opts.limit ?? 30);
  // Resolve example sentences only for the rows we keep.
  return limited.map((r) => ({ ...r, example: sentenceContaining(r.example, r.phrase) }));
}

function answerTokens(answer: string): Set<string> {
  return new Set(tokenize(answer).filter((t) => !isStopword(t)));
}

/** Tossups whose primary answer is the searched answer. */
export function tossupsFor(tossups: readonly Tossup[], answer: string): Tossup[] {
  return tossups.filter((t) => answerMatches(t.answerSanitized, answer));
}

// ---------------------------------------------------------------------------
// Fact Sheet
// ---------------------------------------------------------------------------

export interface FactSheet {
  answer: string;
  /** Tossups actually about the answer (after filtering the search results). */
  tossups: number;
  /** Most common display form of the answer. */
  display: string;
  clues: PhraseStat[];
  /** Mean difficulty and year range of the sample, for context. */
  difficulty: number | null;
  years: [number, number] | null;
}

function mostCommon(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = '';
  let bestN = 0;
  for (const [v, n] of counts) if (n > bestN) [best, bestN] = [v, n];
  return best;
}

/** Recurring clues for an answer, with how often and how early they come up. */
export function factSheet(tossups: readonly Tossup[], answer: string, limit = 25): FactSheet {
  const mine = tossupsFor(tossups, answer);
  const years = mine.map((t) => t.setYear).filter((y) => y > 0);
  return {
    answer,
    tossups: mine.length,
    display: mostCommon(mine.map((t) => primaryAnswer(t.answerSanitized))) || answer,
    clues: recurringPhrases(
      mine.map((t) => t.questionSanitized),
      { exclude: answerTokens(answer), minCount: mine.length >= 3 ? 2 : 1, limit },
    ),
    difficulty:
      mine.length > 0 ? mine.reduce((s, t) => s + t.difficulty, 0) / mine.length : null,
    years: years.length > 0 ? [Math.min(...years), Math.max(...years)] : null,
  };
}

// ---------------------------------------------------------------------------
// Keyword Frequency
// ---------------------------------------------------------------------------

export interface WordStat {
  word: string;
  /** Tossups containing the word. */
  tossups: number;
  share: number;
  /** Total occurrences. */
  occurrences: number;
}

/** Words most associated with an answer: content words by how many of its tossups use them. */
export function keywordsForAnswer(tossups: readonly Tossup[], answer: string, limit = 30): WordStat[] {
  const mine = tossupsFor(tossups, answer);
  const exclude = answerTokens(answer);
  const df = new Map<string, number>();
  const tf = new Map<string, number>();
  for (const t of mine) {
    const words = contentWords(cleanQuestion(t.questionSanitized)).filter(
      (w) => !exclude.has(w) && !/^\d+$/.test(w),
    );
    for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1);
    for (const w of new Set(words)) df.set(w, (df.get(w) ?? 0) + 1);
  }
  const n = mine.length || 1;
  return [...df.entries()]
    .map(([word, d]) => ({ word, tossups: d, share: d / n, occurrences: tf.get(word) ?? d }))
    .filter((w) => mine.length < 3 || w.tossups >= 2)
    .sort((a, b) => b.tossups - a.tossups || b.occurrences - a.occurrences || a.word.localeCompare(b.word))
    .slice(0, limit);
}

export interface AnswerStat {
  key: string;
  /** Most common display form. */
  answer: string;
  count: number;
  share: number;
}

/** Groups tossups by answer (normalized primary answer), most frequent first. */
export function answerCounts(tossups: readonly Tossup[], limit = 30): AnswerStat[] {
  const groups = new Map<string, string[]>();
  for (const t of tossups) {
    const key = answerKey(t.answerSanitized);
    if (!key) continue;
    groups.set(key, [...(groups.get(key) ?? []), primaryAnswer(t.answerSanitized)]);
  }
  const n = tossups.length || 1;
  return [...groups.entries()]
    .map(([key, forms]) => ({ key, answer: mostCommon(forms), count: forms.length, share: forms.length / n }))
    .sort((a, b) => b.count - a.count || a.answer.localeCompare(b.answer))
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// Buzzwords
// ---------------------------------------------------------------------------

/**
 * Candidate giveaway phrases for an answer: phrases that recur in the late
 * part (after the power mark, plus the giveaway sentence) of its tossups.
 */
export function buzzwordCandidates(tossups: readonly Tossup[], answer: string, limit = 6): PhraseStat[] {
  const mine = tossupsFor(tossups, answer);
  const texts = mine.map((t) => `${lateText(t.questionSanitized)} ${giveawayOf(t.questionSanitized)}`);
  return recurringPhrases(texts, {
    exclude: answerTokens(answer),
    minCount: mine.length >= 3 ? 2 : 1,
    limit,
  });
}

export type BuzzVerdict = 'buzzword' | 'strong' | 'shared';

export interface BuzzwordScore {
  phrase: string;
  /** All tossups in the database whose text contains the phrase. */
  totalCount: number;
  /** How many of those we looked at. */
  sampled: number;
  /** Of the sampled ones, how many were for the target answer. */
  forTarget: number;
  /** forTarget / sampled. */
  purity: number;
  /** The answer the phrase points to most often in the sample. */
  topAnswer: string;
  verdict: BuzzVerdict;
  /** purity weighted by how established the phrase is. Higher is better. */
  score: number;
}

/**
 * Scores a phrase as a buzzword for `answer`, given a sample of tossups
 * whose text contains it. Purity is the share of the sample that is for the
 * answer; a phrase seen only once or twice is discounted.
 */
export function scoreBuzzword(
  phrase: string,
  answer: string,
  sample: readonly Tossup[],
  totalCount: number,
): BuzzwordScore {
  const forTarget = sample.filter((t) => answerMatches(t.answerSanitized, answer)).length;
  const sampled = sample.length;
  const purity = sampled === 0 ? 0 : forTarget / sampled;
  const top = answerCounts(sample, 1)[0];
  const support = Math.min(1, Math.log2(1 + Math.max(totalCount, sampled)) / Math.log2(1 + 10));
  const verdict: BuzzVerdict = purity >= 0.8 ? 'buzzword' : purity >= 0.5 ? 'strong' : 'shared';
  return {
    phrase,
    totalCount,
    sampled,
    forTarget,
    purity,
    topAnswer: top?.answer ?? '',
    verdict,
    score: purity * support,
  };
}

export function rankBuzzwords(scores: readonly BuzzwordScore[]): BuzzwordScore[] {
  return [...scores].sort((a, b) => b.score - a.score || b.totalCount - a.totalCount);
}

// ---------------------------------------------------------------------------
// Canon Tracker
// ---------------------------------------------------------------------------

export type CanonStatus = 'converted' | 'missed' | 'unheard';

export interface CanonRow {
  answer: string;
  /** How often the answer comes up in QB Reader. */
  frequency: number;
  status: CanonStatus;
  heard: number;
  correct: number;
}

/** Whether an event's answerline is the canon answer. */
function eventMatches(eventAnswer: string, canonKey: string, canonTokens: readonly string[]): boolean {
  const key = answerKey(eventAnswer);
  if (key === canonKey) return true;
  if (canonTokens.length === 0) return false;
  const have = new Set(tokenize(primaryAnswer(eventAnswer)));
  return canonTokens.every((t) => have.has(t));
}

/**
 * Classifies each common answer against the player's attempt history:
 * converted (answered correctly at least once), missed (heard, never
 * converted) or unheard. Only events that kept a question snapshot carry an
 * answerline, so older events without one are ignored.
 */
export function canonStatus(
  common: readonly { answer: string; count: number }[],
  events: readonly AttemptEvent[],
  category?: Category,
): CanonRow[] {
  const relevant = events.filter(
    (e) => e.questionSnapshot?.answerSanitized && (category === undefined || e.category === category),
  );
  return common.map(({ answer, count }) => {
    const key = answerKey(answer);
    const tokens = tokenize(primaryAnswer(answer)).filter((t) => !['the', 'a', 'an'].includes(t));
    const hits = relevant.filter((e) => eventMatches(e.questionSnapshot!.answerSanitized, key, tokens));
    const correct = hits.filter((e) => e.points > 0 || e.directive === 'accept').length;
    const status: CanonStatus = correct > 0 ? 'converted' : hits.length > 0 ? 'missed' : 'unheard';
    return { answer, frequency: count, status, heard: hits.length, correct };
  });
}

export function canonSummary(rows: readonly CanonRow[]): Record<CanonStatus, number> {
  const out: Record<CanonStatus, number> = { converted: 0, missed: 0, unheard: 0 };
  for (const r of rows) out[r.status]++;
  return out;
}

/** A regex that matches any of the answers, for one /api/query drill request. */
export function drillRegex(answers: readonly string[]): string {
  return answers
    .map((a) => escapeRegex(primaryAnswer(a)))
    .filter(Boolean)
    .join('|');
}

/** Picks up to `perAnswer` tossups for each answer, in answer order, no repeats. */
export function pickDrill(tossups: readonly Tossup[], answers: readonly string[], perAnswer = 2): Tossup[] {
  const out: Tossup[] = [];
  const used = new Set<string>();
  for (const a of answers) {
    let n = 0;
    for (const t of tossups) {
      if (n >= perAnswer) break;
      if (used.has(t.id) || !answerMatches(t.answerSanitized, primaryAnswer(a))) continue;
      used.add(t.id);
      out.push(t);
      n++;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Answer Clusters
// ---------------------------------------------------------------------------

export interface PhraseHits {
  phrase: string;
  /** Tossups whose text contains the phrase. */
  tossups: readonly Tossup[];
}

export interface ClusterNeighbor {
  answer: string;
  key: string;
  /** Target-answer phrases this answer's tossups also use. */
  shared: string[];
  /** Tossups of this answer across all phrase searches. */
  occurrences: number;
  /** Phrases that point to this answer and not to the target. */
  onlyThem: string[];
  /** Target phrases this answer's tossups never use. */
  onlyTarget: string[];
}

/**
 * Answers that share clues with the target. `hits` are phrase searches for
 * the target's recurring clues; any other answer turning up in them shares
 * that clue. Separating clues come from each answer's own tossups.
 */
export function clusterAnswers(
  target: string,
  targetTossups: readonly Tossup[],
  hits: readonly PhraseHits[],
  limit = 6,
): ClusterNeighbor[] {
  interface Neighbor {
    forms: string[];
    shared: Set<string>;
    tossups: Map<string, Tossup>;
  }
  const neighbors = new Map<string, Neighbor>();
  for (const { phrase, tossups } of hits) {
    for (const t of tossups) {
      if (answerMatches(t.answerSanitized, target)) continue;
      const key = answerKey(t.answerSanitized);
      if (!key) continue;
      const n: Neighbor = neighbors.get(key) ?? { forms: [], shared: new Set(), tossups: new Map() };
      n.forms.push(primaryAnswer(t.answerSanitized));
      n.shared.add(phrase);
      n.tossups.set(t.id, t);
      neighbors.set(key, n);
    }
  }

  const mine = tossupsFor(targetTossups, target);
  const targetText = mine.map((t) => normalizeForSearch(t.questionSanitized));
  const targetPhrases = recurringPhrases(
    mine.map((t) => t.questionSanitized),
    { exclude: answerTokens(target), minCount: mine.length >= 3 ? 2 : 1, limit: 12 },
  ).map((p) => p.phrase);

  return [...neighbors.entries()]
    .map(([key, n]) => {
      const theirs = [...n.tossups.values()];
      const theirText = theirs.map((t) => normalizeForSearch(t.questionSanitized));
      const answer = mostCommon(n.forms);
      const onlyThem = recurringPhrases(
        theirs.map((t) => t.questionSanitized),
        { exclude: new Set([...answerTokens(answer), ...answerTokens(target)]), minCount: 1, limit: 200 },
      )
        .filter((p) => !targetText.some((txt) => txt.includes(` ${p.phrase} `)) && !n.shared.has(p.phrase))
        .sort((a, b) => b.count - a.count || specificity(b.phrase) - specificity(a.phrase))
        .map((p) => p.phrase);
      const onlyTarget = targetPhrases
        .filter((p) => !theirText.some((txt) => txt.includes(` ${p} `)))
        .slice(0, 3);
      return {
        answer,
        key,
        shared: [...n.shared],
        occurrences: n.tossups.size,
        onlyThem: distinctPhrases(onlyThem, 3),
        onlyTarget,
      };
    })
    .sort((a, b) => b.shared.length - a.shared.length || b.occurrences - a.occurrences || a.answer.localeCompare(b.answer))
    .slice(0, limit);
}

/** The first `n` phrases that do not share two or more words with one already kept. */
export function distinctPhrases(phrases: readonly string[], n: number): string[] {
  const kept: string[] = [];
  for (const p of phrases) {
    if (kept.length >= n) break;
    const words = new Set(p.split(' '));
    const overlaps = kept.some((k) => k.split(' ').filter((w) => words.has(w)).length >= 2);
    if (!overlaps) kept.push(p);
  }
  return kept;
}

/** Rough distinctiveness: long content words weigh more than short ones. */
export function specificity(phrase: string): number {
  return phrase
    .split(' ')
    .filter((t) => !isStopword(t) && !/^\d+$/.test(t))
    .reduce((s, t) => s + Math.min(t.length, 10), 0);
}

function normalizeForSearch(text: string): string {
  return ` ${tokenize(cleanQuestion(text)).join(' ')} `;
}

// ---------------------------------------------------------------------------
// Pyramid Check
// ---------------------------------------------------------------------------

/**
 * Picks a 3-5 word search phrase from a clue: the window with the most
 * distinctive words (capitalized names and long words weigh more), never
 * crossing punctuation, starting and ending on content words.
 */
export function lookupPhrase(clue: string): string {
  const text = stripTags(clue)
    .replace(/\bfor\s+(10|ten|15|fifteen)\s+points\b/gi, ' ')
    .replace(/\(\*\)/g, ' ');
  const segments = text.split(/[,;:"“”()[\]—–?!.]+|\s-\s/);
  let best = '';
  let bestScore = -1;
  for (const seg of segments) {
    const words = seg.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')).filter(Boolean);
    for (let i = 0; i < words.length; i++) {
      for (let n = 3; n <= 5 && i + n <= words.length; n++) {
        const win = words.slice(i, i + n);
        const first = tokenize(win[0] as string)[0] ?? '';
        const last = tokenize(win[n - 1] as string)[0] ?? '';
        if (isStopword(first) || isStopword(last)) continue;
        let score = 0;
        for (const w of win) {
          const tok = tokenize(w)[0] ?? '';
          if (isStopword(tok)) continue;
          score += 1;
          if (/^\p{Lu}/u.test(w) && w !== win[0]) score += 1.5;
          else if (/^\p{Lu}/u.test(w)) score += 1;
          if (tok.length >= 7) score += 0.5;
        }
        // Prefer tighter windows at equal score.
        score -= n * 0.05;
        if (score > bestScore) {
          bestScore = score;
          best = win.join(' ');
        }
      }
    }
  }
  if (best) return best;
  // Short clue: fall back to its content words.
  return contentWords(text).slice(0, 4).join(' ');
}

export interface PyramidInputClue {
  text: string;
  phrase: string;
  /** Tossups containing the phrase (the lookup sample). */
  hits: readonly Tossup[];
  /** Total matches reported by QB Reader. */
  total: number;
  giveaway?: boolean;
}

export interface PyramidRow {
  index: number;
  text: string;
  phrase: string;
  total: number;
  /** Positions of the phrase in each sampled tossup. */
  positions: number[];
  /** Median position, null when the clue was never found. */
  median: number | null;
  band: PositionBand | null;
  giveaway: boolean;
  /** Set when a later clue in the paste is usually used earlier (harder) than this one. */
  outOfOrder: { laterIndex: number; laterMedian: number } | null;
}

export interface PyramidReport {
  rows: PyramidRow[];
  flagged: number;
  /** Clues with no matches at all: probably new or hard, which is fine early. */
  unseen: number;
}

/**
 * Tossups that match half or more of the pasted clues (at least two): that
 * is the pasted tossup itself already in QB Reader, and counting it would
 * just echo the paste's own order back.
 */
export function selfMatches(clues: readonly { hits: readonly Tossup[] }[]): Set<string> {
  const seenIn = new Map<string, number>();
  for (const c of clues) {
    for (const id of new Set(c.hits.map((t) => t.id))) seenIn.set(id, (seenIn.get(id) ?? 0) + 1);
  }
  const threshold = Math.max(2, Math.ceil(clues.length / 2));
  return new Set([...seenIn.entries()].filter(([, n]) => n >= threshold).map(([id]) => id));
}

/** Minimum gap in median position before a pair of clues counts as out of order. */
export const PYRAMID_MARGIN = 0.15;

/**
 * Checks a tossup's clue order against where those clues usually sit in
 * QB Reader. In a pyramidal tossup each clue is harder (usually appears
 * earlier) than the next, so medians should rise through the paste. A clue
 * is flagged when some later clue's median is at least PYRAMID_MARGIN lower
 * (that later clue is usually used earlier, so it is harder). The giveaway is
 * skipped: it is late by construction.
 */
export function pyramidCheck(clues: readonly PyramidInputClue[]): PyramidReport {
  const self = selfMatches(clues);
  const rows: PyramidRow[] = clues.map((c, index) => {
    const positions = c.hits
      .filter((t) => !self.has(t.id))
      .map((t) => phrasePosition(t.questionSanitized, c.phrase))
      .filter((p): p is number => p !== null);
    const m = median(positions);
    return {
      index,
      text: c.text,
      phrase: c.phrase,
      total: c.total,
      positions,
      median: m,
      band: m === null ? null : positionBand(m),
      giveaway: c.giveaway ?? false,
      outOfOrder: null,
    };
  });

  for (const row of rows) {
    if (row.median === null || row.giveaway) continue;
    let worst: { laterIndex: number; laterMedian: number } | null = null;
    for (const later of rows.slice(row.index + 1)) {
      if (later.median === null || later.giveaway) continue;
      if (row.median - later.median >= PYRAMID_MARGIN && (!worst || later.median < worst.laterMedian)) {
        worst = { laterIndex: later.index, laterMedian: later.median };
      }
    }
    row.outOfOrder = worst;
  }

  return {
    rows,
    flagged: rows.filter((r) => r.outOfOrder !== null).length,
    unseen: rows.filter((r) => r.median === null && !r.giveaway).length,
  };
}

/** Splits a pasted tossup into the clues Pyramid Check looks up. */
export function cluesForCheck(pasted: string): { text: string; phrase: string; giveaway: boolean }[] {
  return splitClues(pasted)
    .filter((c) => c.text.split(/\s+/).length >= 3)
    .map((c) => ({ text: c.text, phrase: lookupPhrase(c.text), giveaway: c.giveaway }));
}

// ---------------------------------------------------------------------------
// Quotations
// ---------------------------------------------------------------------------

export interface QuotePrompt {
  passage: string;
  tossup: Tossup;
}

/**
 * Quoted passages from a tossup that make a fair drill: at least `minWords`
 * words, and none of the answer's own words (which would give it away).
 */
export function extractQuotes(t: Tossup, minWords = 6): QuotePrompt[] {
  const text = cleanQuestion(t.questionSanitized).replace(/[“”]/g, '"');
  const banned = answerTokens(primaryAnswer(t.answerSanitized));
  const out: QuotePrompt[] = [];
  const re = /"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const passage = (m[1] ?? '').trim().replace(/[,;:.]$/, '');
    if (passage.split(/\s+/).length < minWords) continue;
    // " , " or " ." means the sanitizer cut a word out; the passage would read wrong.
    if (/\s[,.;:]/.test(passage)) continue;
    if (tokenize(passage).some((tok) => banned.has(tok))) continue;
    out.push({ passage, tossup: t });
  }
  return out;
}

/**
 * What the tossup asks for, from its giveaway: "name this novel" → "novel",
 * "what author" → "author". null when the giveaway does not say.
 */
export function askedFor(question: string): string | null {
  const g = giveawayOf(question);
  const m =
    /\b(?:name|identify|give)\s+(?:this|these|the)\s+([a-z][a-z-]*(?:\s+(?:novel|play|poem|story|author|writer|poet|work|collection))?)/i.exec(g) ??
    /\b(?:what|which)\s+([a-z][a-z-]*)/i.exec(g);
  const word = m?.[1]?.toLowerCase().trim();
  if (!word || ['is', 'was', 'are', 'does', 'did', 'do', 'has'].includes(word)) return null;
  return word;
}

/** One quote per tossup (the longest), across a batch. */
export function quotePool(tossups: readonly Tossup[], minWords = 6): QuotePrompt[] {
  const out: QuotePrompt[] = [];
  for (const t of tossups) {
    const qs = extractQuotes(t, minWords).sort((a, b) => b.passage.length - a.passage.length);
    if (qs[0]) out.push(qs[0]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Packet Builder
// ---------------------------------------------------------------------------

/**
 * Relative weight of each category in a balanced packet, roughly the
 * standard high school distribution (lit, history and science heaviest).
 */
export const PACKET_WEIGHTS: Record<Category, number> = {
  Literature: 4,
  History: 4,
  Science: 4,
  'Fine Arts': 3,
  Religion: 1,
  Mythology: 1,
  Philosophy: 1,
  'Social Science': 1,
  Geography: 1,
  'Current Events': 1,
  'Other Academic': 1,
  'Pop Culture': 1,
};

/**
 * How many tossups each chosen category gets, summing to `total`.
 * Largest-remainder apportionment over PACKET_WEIGHTS; ties go to the
 * category listed first.
 */
export function planPacket(categories: readonly Category[], total: number): { category: Category; count: number }[] {
  const cats = [...new Set(categories)];
  if (cats.length === 0 || total <= 0) return [];
  const weightSum = cats.reduce((s, c) => s + PACKET_WEIGHTS[c], 0);
  const raw = cats.map((c) => (PACKET_WEIGHTS[c] / weightSum) * total);
  const counts = raw.map((r) => Math.floor(r));
  let left = total - counts.reduce((s, n) => s + n, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    counts[i] = (counts[i] ?? 0) + 1;
    left--;
  }
  return cats.map((category, i) => ({ category, count: counts[i] ?? 0 })).filter((p) => p.count > 0);
}

/**
 * Orders fetched tossups into a packet: duplicates removed, categories
 * spread out so the same one does not come up twice in a row when it can
 * be avoided (round-robin from the biggest bucket).
 */
export function assemblePacket(byCategory: readonly { category: Category; tossups: readonly Tossup[] }[]): Tossup[] {
  const seen = new Set<string>();
  const buckets = byCategory.map((b) => ({
    category: b.category,
    queue: b.tossups.filter((t) => {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    }),
  }));
  const out: Tossup[] = [];
  let last: Category | null = null;
  for (;;) {
    const open = buckets.filter((b) => b.queue.length > 0);
    if (open.length === 0) break;
    open.sort((a, b) => b.queue.length - a.queue.length);
    const pick = open.find((b) => b.category !== last) ?? open[0]!;
    out.push(pick.queue.shift()!);
    last = pick.category;
  }
  return out;
}

/**
 * Plain-text packet for printing or reading aloud, in the standard packet
 * layout (numbered question, ANSWER: line, <Category - Subcategory> tag).
 */
export function packetToText(packet: readonly Tossup[], title: string): string {
  const lines = [title, 'Questions from QB Reader (qbreader.org)', '', 'Tossups'];
  packet.forEach((t, i) => {
    lines.push(`${i + 1}. ${t.questionSanitized}`);
    lines.push(`ANSWER: ${t.answerSanitized}`);
    lines.push(`<${t.category} - ${t.subcategory}> (${t.setName})`);
    lines.push('');
  });
  return lines.join('\n');
}

/** JSON packet, with field names matching QB Reader's own tossup objects. */
export function packetToJson(packet: readonly Tossup[], title: string): string {
  return JSON.stringify(
    {
      name: title,
      source: 'Questions from QB Reader (qbreader.org)',
      tossups: packet.map((t) => ({
        _id: t.id,
        question: t.question,
        question_sanitized: t.questionSanitized,
        answer: t.answer,
        answer_sanitized: t.answerSanitized,
        category: t.category,
        subcategory: t.subcategory,
        difficulty: t.difficulty,
        set: { name: t.setName, year: t.setYear },
      })),
    },
    null,
    2,
  );
}
