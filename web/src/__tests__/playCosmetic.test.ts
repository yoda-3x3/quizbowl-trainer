/**
 * PR 3 pure logic: AI Rival adaptation + round rules, moderator scoring and
 * undo, layout ordering, cosmetics normalisation, plus renderToString smoke
 * tests for the new screens.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { BOT_ROSTER } from '../../workers/room/botRoster';
import {
  PERSONAS,
  addRound,
  normalizeRecord,
  personaById,
  planRival,
  playerForm,
  rivalProfile,
  type RivalRound,
} from '../rival/model';
import { newRound, playerAnswer, playerBuzz, playerDepth, rivalAnswer, tick } from '../rival/match';
import {
  bonusOn,
  describe as describeAction,
  newGame,
  normalizeGame,
  scoreBonus,
  scoreTossup,
  scoreboard,
  setQuestion,
  setTeamCount,
  undo,
} from '../moderator/scoreboard';
import { moveCard, moveIndex, normalizeLayout, resolveOrder, toggleHidden, visibleCards } from '../layout/layout';
import { HOME_CARDS, HOME_IDS, PROFILE_IDS } from '../layout/cards';
import { groupCards } from '../screens/Home';
import { DEFAULT_COSMETICS, normalizeCosmetics } from '../cosmetics/store';
import { effectFor } from '../cosmetics/effects';
import { __resetAuth, __setAuth } from '../auth';
import RivalScreen from '../rival/RivalScreen';
import ModeratorScreen from '../moderator/ModeratorScreen';
import ChallengeScreen from '../challenge/ChallengeScreen';
import LayoutEditor from '../layout/LayoutEditor';
import CosmeticsSettings from '../cosmetics/CosmeticsSettings';
import CosmeticBackdrop from '../cosmetics/CosmeticBackdrop';
import { seededRandom } from '../../workers/room/bots';

const round = (correct: boolean | null, depth: number | null, playerPoints = 0, rivalPoints = 0): RivalRound => ({
  at: 0,
  playerCorrect: correct,
  playerDepth: depth,
  playerPoints,
  rivalPoints,
});

describe('AI Rival adaptation', () => {
  it('starts from the seed, then follows your rival rounds', () => {
    const seeded = playerForm([], { accuracy: 0.3, depth: 0.8, heard: 50 });
    expect(seeded.accuracy).toBeCloseTo(0.3);
    expect(seeded.depth).toBeCloseTo(0.8);
    expect(seeded.samples).toBe(0);

    const strong = Array.from({ length: 20 }, () => round(true, 0.4, 10));
    const f = playerForm(strong, { accuracy: 0.3, depth: 0.8, heard: 50 });
    expect(f.accuracy).toBeCloseTo(1);
    expect(f.depth).toBeCloseTo(0.4);
  });

  it('weights recent rounds most and ignores rounds you never answered', () => {
    const old = Array.from({ length: 10 }, () => round(false, null));
    const recent = Array.from({ length: 10 }, () => round(true, 0.5, 10));
    const improving = playerForm([...old, ...recent]);
    const declining = playerForm([...recent, ...old]);
    expect(improving.accuracy).toBeGreaterThan(0.5);
    expect(declining.accuracy).toBeLessThan(0.5);
    const skipped = playerForm([...recent, ...Array.from({ length: 10 }, () => round(null, null, 0, 10))]);
    expect(skipped.accuracy).toBeCloseTo(1);
    expect(skipped.samples).toBe(10);
  });

  it('aims a little before your typical buzz and a little above your accuracy', () => {
    const form = { accuracy: 0.6, depth: 0.7, samples: 20 };
    for (const p of PERSONAS) {
      const prof = rivalProfile(form, p);
      expect(prof.buzzMean).toBeLessThan(form.depth);
      expect(prof.pKnow).toBeGreaterThan(form.accuracy);
    }
    // Gets earlier as you do.
    const pilot = personaById('pilot');
    expect(rivalProfile({ ...form, depth: 0.4 }, pilot).buzzMean).toBeLessThan(rivalProfile(form, pilot).buzzMean);
    expect(personaById('nope').id).toBe('pilot');
  });

  it('plans a buzz on the bot skill model, around the target depth', () => {
    const schedule = Array.from({ length: 100 }, (_, i) => i * 300);
    const prof = rivalProfile({ accuracy: 0.9, depth: 0.6, samples: 30 }, personaById('sage'));
    const rand = seededRandom(7);
    const words: number[] = [];
    for (let i = 0; i < 300; i++) {
      const p = planRival(prof, schedule, rand);
      if (p && p.correct) words.push(p.word);
    }
    const mean = words.reduce((s, w) => s + w, 0) / words.length / 100;
    expect(mean).toBeGreaterThan(0.45);
    expect(mean).toBeLessThan(0.62);
  });

  it('never uses a bot roster name and is always shown as AI', () => {
    const roster = BOT_ROSTER.map((b) => b.username.toLowerCase());
    for (const p of PERSONAS) expect(roster.some((r) => r.includes(p.name.toLowerCase()))).toBe(false);
  });

  it('keeps a bounded local record', () => {
    let rec = normalizeRecord(null);
    for (let i = 0; i < 250; i++) rec = addRound(rec, round(true, 0.5, 10, 0));
    expect(rec.rounds).toHaveLength(200);
    expect(rec.you).toBe(2500);
    expect(rec.youTook).toBe(250);
    expect(normalizeRecord({ persona: 'spark', rounds: 'junk' }).persona).toBe('spark');
  });
});

describe('AI Rival round rules', () => {
  it('rival buzzes on its word and takes it in power', () => {
    let s = newRound(20, 8, { word: 5, correct: true });
    s = tick(s, 5);
    expect(s.phase).toBe('reading');
    s = tick(s, 6);
    expect(s.phase).toBe('rival');
    s = rivalAnswer(s);
    expect(s).toMatchObject({ phase: 'resolved', winner: 'rival', rivalPoints: 15, powered: true });
  });

  it('you buzz first and win; the rival never answers', () => {
    let s = newRound(20, 3, { word: 12, correct: true });
    s = playerBuzz(s, 10);
    expect(s.playerBuzzWord).toBe(9);
    s = playerAnswer(s, true);
    expect(s).toMatchObject({ phase: 'resolved', winner: 'player', playerPoints: 10, rivalPoints: 0 });
    expect(playerDepth(s)).toBeCloseTo(0.5);
  });

  it('a neg hands the rest of the question to the other side', () => {
    let s = newRound(20, null, { word: 15, correct: true });
    s = playerBuzz(s, 4);
    s = playerAnswer(s, false);
    expect(s).toMatchObject({ phase: 'reading', playerLocked: true, playerPoints: -5 });
    expect(playerBuzz(s, 6)).toBe(s);
    s = tick(s, 16);
    s = rivalAnswer(s);
    expect(s).toMatchObject({ phase: 'resolved', winner: 'rival', rivalPoints: 10 });
  });

  it('a rival neg lets you answer at the end for 10, no neg possible there', () => {
    let s = newRound(10, null, { word: 3, correct: false });
    s = tick(s, 4);
    s = rivalAnswer(s);
    expect(s).toMatchObject({ phase: 'reading', rivalLocked: true, rivalPoints: -5 });
    s = tick(s, 10);
    expect(s.phase).toBe('end');
    const wrong = playerAnswer(s, false);
    expect(wrong).toMatchObject({ phase: 'resolved', playerPoints: 0, winner: null });
    expect(playerAnswer(s, true)).toMatchObject({ playerPoints: 10, winner: 'player' });
  });

  it('both out means a dead tossup', () => {
    let s = newRound(10, null, { word: 6, correct: false });
    s = playerBuzz(s, 2);
    s = playerAnswer(s, false);
    s = tick(s, 7);
    s = rivalAnswer(s);
    expect(s).toMatchObject({ phase: 'resolved', winner: null, playerPoints: -5, rivalPoints: -5 });
  });
});

describe('moderator scoreboard', () => {
  it('scores tossups and bonuses, capped at 30 bonus per team per tossup', () => {
    let g = newGame(3);
    g = scoreTossup(g, 0, 15);
    g = scoreBonus(g, 0);
    g = scoreBonus(g, 0);
    g = scoreBonus(g, 0);
    g = scoreBonus(g, 0);
    expect(bonusOn(g, 0, 1)).toBe(30);
    g = scoreTossup(g, 1, -5);
    g = setQuestion(g, 2);
    g = scoreTossup(g, 2, 10);
    g = scoreBonus(g, 2, 20);
    const lines = scoreboard(g);
    expect(lines.map((l) => l.score)).toEqual([45, -5, 30]);
    expect(lines[0]).toMatchObject({ powers: 1, bonus: 30 });
    expect(lines[1]).toMatchObject({ negs: 1 });
  });

  it('undo removes exactly the last action', () => {
    let g = newGame(2);
    g = scoreTossup(g, 0, 10);
    g = scoreBonus(g, 0);
    expect(describeAction(g, g.log[g.log.length - 1]!)).toBe('Team 1 bonus +10');
    g = undo(g);
    expect(scoreboard(g)[0]!.score).toBe(10);
    g = undo(g);
    g = undo(g);
    expect(g.log).toEqual([]);
  });

  it('resizes the field and survives storage round trips', () => {
    let g = newGame(4);
    g = scoreTossup(g, 3, 10);
    g = setTeamCount(g, 2);
    expect(g.teams).toHaveLength(2);
    expect(g.log).toEqual([]);
    expect(setTeamCount(g, 99).teams).toHaveLength(12);
    expect(scoreTossup(g, 5, 10)).toBe(g);
    const back = normalizeGame(JSON.parse(JSON.stringify(scoreTossup(g, 1, 15))));
    expect(scoreboard(back)[1]!.score).toBe(15);
    expect(normalizeGame({ teams: [], log: 'x' }).teams).toHaveLength(2);
    expect(normalizeGame({ teams: ['A'], log: [{ kind: 'tossup', team: 0, points: 20, question: 1 }] }).log).toEqual([]);
  });
});

describe('layout ordering', () => {
  const defaults = ['a', 'b', 'c', 'd'];
  it('keeps saved order, drops unknown ids, slots new cards after their default neighbour', () => {
    expect(resolveOrder(defaults, null)).toEqual(defaults);
    expect(resolveOrder(defaults, { order: ['d', 'x', 'a'], hidden: [] })).toEqual(['d', 'a', 'b', 'c']);
    expect(resolveOrder(['n', ...defaults], { order: ['c', 'a', 'b', 'd'], hidden: [] })).toEqual(['n', 'c', 'a', 'b', 'd']);
    expect(visibleCards(defaults, { order: ['b', 'a', 'c', 'd'], hidden: ['a', 'zzz'] })).toEqual(['b', 'c', 'd']);
  });

  it('moves and hides', () => {
    expect(moveCard(defaults, 'a', -1)).toEqual(defaults);
    expect(moveCard(defaults, 'a', 1)).toEqual(['b', 'a', 'c', 'd']);
    expect(moveCard(defaults, 'd', 1)).toEqual(defaults);
    expect(moveIndex(defaults, 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveIndex(defaults, 0, 99)).toEqual(['b', 'c', 'd', 'a']);
    expect(toggleHidden(['a'], 'a')).toEqual([]);
    expect(toggleHidden([], 'a')).toEqual(['a']);
    expect(normalizeLayout({ order: ['ok', 'Bad!', 'ok'], hidden: 'x' })).toEqual({ order: ['ok'], hidden: [] });
    expect(normalizeLayout({ hidden: [] })).toBeNull();
  });

  it('groups plain mode cards into grids between standalone blocks', () => {
    expect(groupCards(HOME_IDS).map((g) => g.kind)).toEqual(['block', 'grid', 'block', 'block', 'block']);
    expect(groupCards(['bonus', 'numbers', 'rival', 'challenge'])).toEqual([
      { kind: 'grid', ids: ['bonus'] },
      { kind: 'block', ids: ['numbers'] },
      { kind: 'grid', ids: ['rival', 'challenge'] },
    ]);
    expect(new Set(HOME_IDS).size).toBe(HOME_CARDS.length);
    expect(PROFILE_IDS).toEqual(['head', 'achievements', 'categories', 'trackers', 'recent']);
  });
});

describe('cosmetics', () => {
  it('defaults everything off and coerces junk', () => {
    expect(normalizeCosmetics(null)).toEqual(DEFAULT_COSMETICS);
    expect(DEFAULT_COSMETICS.backdrop).toBe('off');
    expect(normalizeCosmetics({ backdrop: 'lava', readFont: 'comic', dropCap: 1 })).toEqual(DEFAULT_COSMETICS);
    expect(normalizeCosmetics({ backdrop: 'aurora', buzzEffects: true, readFont: 'mono' })).toMatchObject({
      backdrop: 'aurora',
      buzzEffects: true,
      readFont: 'mono',
    });
  });

  it('maps a result to its effect', () => {
    expect(effectFor(15, true)).toBe('power');
    expect(effectFor(10, false)).toBe('ten');
    expect(effectFor(-5, false)).toBe('neg');
    expect(effectFor(0, false)).toBeNull();
  });
});

describe('render smoke', () => {
  afterEach(() => {
    __resetAuth();
    vi.restoreAllMocks();
  });

  function quiet(el: React.ReactElement): string {
    const original = globalThis.fetch;
    const forbidden = vi.fn(() => {
      throw new Error('must not fetch during render');
    });
    globalThis.fetch = forbidden as unknown as typeof fetch;
    try {
      const html = renderToString(el);
      expect(forbidden).not.toHaveBeenCalled();
      return html;
    } finally {
      globalThis.fetch = original;
    }
  }

  it('AI Rival opens on the persona picker, labelled AI', () => {
    const html = quiet(createElement(RivalScreen, { onExit: () => {} }));
    expect(html).toContain('AI Rival');
    expect(html).toContain('Pilot · AI');
    expect(html.replace(/<!-- -->/g, '')).toContain('Play Pilot');
  });

  it('Moderator renders a scoreboard and the key help', () => {
    const html = quiet(createElement(ModeratorScreen, { onExit: () => {} }));
    expect(html).toContain('Team 1');
    expect(html).toContain('+15');
    expect(html).toContain('B+10');
    expect(html).toContain('U undo');
  });

  it('Challenge asks signed-out players to sign in', () => {
    const html = quiet(createElement(ChallengeScreen, { onExit: () => {} }));
    expect(html).toContain('Sign in from Settings');
  });

  it('Challenge offers a new set when signed in', () => {
    __setAuth({ user: { id: 1, username: 'a', role: 'user', tosVersion: null, tourDone: true } as never, loading: false });
    const html = quiet(createElement(ChallengeScreen, { onExit: () => {} }));
    expect(html).toContain('Play the set');
    expect(html).toContain('Your challenges');
  });

  it('layout editor and cosmetics settings render', () => {
    const editor = quiet(createElement(LayoutEditor, { surface: 'home', cards: HOME_CARDS }));
    expect(editor).toContain('Move AI Rival up');
    expect(editor).toContain('Reset to default');
    const cos = quiet(createElement(CosmeticsSettings));
    for (const label of ['Aurora', 'Buzz effects', 'Drop cap', 'Follow cursor']) expect(cos).toContain(label);
    expect(quiet(createElement(CosmeticBackdrop))).toBe('');
  });
});
