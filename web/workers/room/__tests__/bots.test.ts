import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  addBot,
  applyJudgement,
  botTick,
  buzz,
  createRoom,
  join,
  leave,
  nextWake,
  snapshot,
  startQuestion,
  type RoomState,
} from '../engine';
import { BOT_ANSWER_DELAY_MAX_MS, botAnswer, levelForElo, planBuzz, seededRandom } from '../bots';
import { BOT_ROSTER } from '../botRoster';
import { BOT_MATCHES_PER_TICK, simulateBotMatches } from '../botActivity';
import { BOT_CEILING_MARGIN, botCeilingPlan, pickBotNear } from '../botStore';
import { buildSchedule } from '../../../src/engine/pacing';

const WORDS = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen'.split(' ');
const SCHEDULE = buildSchedule(WORDS, 150);
const LAST = SCHEDULE[SCHEDULE.length - 1] as number;
const T0 = 5_000_000;

/** A rand that returns the given values in order, then 0.5 forever. */
function scripted(...values: number[]): () => number {
  let i = 0;
  return () => values[i++] ?? 0.5;
}

function roomWithBot(rand: () => number): RoomState {
  const s = createRoom('BOT1');
  join(s, 'human', 'Ahalya', T0, 'a', 1);
  addBot(s, 'bot-900', 'gesualdo_di_venosa', 5, T0, 'b', 900);
  startQuestion(
    s,
    {
      question: { id: 'q1', words: WORDS, powerIndex: 6, category: 'Music', subcategory: null } as never,
      answerline: 'Carlo Gesualdo [accept Prince of Venosa]',
      answerSanitized: 'Carlo Gesualdo [accept Prince of Venosa]',
      schedule: SCHEDULE,
    },
    T0,
    rand,
  );
  return s;
}

describe('planBuzz', () => {
  it('a bot that knows it buzzes and will be right', () => {
    // knows (0 < pKnow), buzz at mean (0.5 -> no spread offset)
    const plan = planBuzz(3, SCHEDULE, scripted(0, 0.5));
    expect(plan?.correct).toBe(true);
    expect(plan!.buzzAt).toBeGreaterThan(0);
    expect(plan!.buzzAt).toBeLessThanOrEqual(LAST + 1);
  });

  it('a bot that does not know usually sits it out', () => {
    expect(planBuzz(3, SCHEDULE, scripted(0.99, 0.99))).toBeNull();
  });

  it('a bot that does not know can neg on a guess', () => {
    const plan = planBuzz(3, SCHEDULE, scripted(0.99, 0, 0.5));
    expect(plan?.correct).toBe(false);
  });

  it('stronger bots buzz earlier on average', () => {
    const avg = (level: 1 | 5) => {
      const rand = seededRandom(level * 7);
      let sum = 0;
      let n = 0;
      for (let i = 0; i < 2000; i++) {
        const p = planBuzz(level, SCHEDULE, rand);
        if (p?.correct) {
          sum += p.buzzAt;
          n++;
        }
      }
      return { mean: sum / n, n };
    };
    const weak = avg(1);
    const strong = avg(5);
    expect(strong.mean).toBeLessThan(weak.mean);
    expect(strong.n).toBeGreaterThan(weak.n);
  });

  it('maps ELO to a level', () => {
    expect(levelForElo(200)).toBe(1);
    expect(levelForElo(700)).toBe(2);
    expect(levelForElo(1200)).toBe(3);
    expect(levelForElo(1700)).toBe(4);
    expect(levelForElo(2400)).toBe(5);
  });

  it('a correct bot gives the main answer, without alternates', () => {
    expect(botAnswer(true, 'Carlo Gesualdo [accept Prince of Venosa]', () => 0)).toBe('Carlo Gesualdo');
    expect(botAnswer(false, 'Carlo Gesualdo', () => 0)).not.toBe('Carlo Gesualdo');
  });
});

describe('a bot in a room', () => {
  it('wakes the room at its buzz point, buzzes, then answers after a delay', () => {
    const s = roomWithBot(scripted(0, 0.5)); // knows, buzzes mid-question
    const plan = s.botPlans?.['bot-900'];
    expect(plan?.correct).toBe(true);
    const wake = nextWake(s, T0) as number;
    expect(wake).toBe(T0 + plan!.buzzAt);

    // Too early: nothing.
    expect(botTick(s, wake - 5).messages).toHaveLength(0);

    const buzzed = botTick(s, wake, () => 0);
    expect(s.phase).toBe('buzzed');
    expect(s.buzzer).toBe('bot-900');
    expect(buzzed.messages[0]).toMatchObject({ t: 'buzz', playerId: 'bot-900' });
    const answerAt = nextWake(s, wake) as number;
    expect(answerAt - wake).toBeLessThanOrEqual(BOT_ANSWER_DELAY_MAX_MS);

    botTick(s, answerAt, () => 0);
    expect(s.phase).toBe('resolved');
    expect(s.reveal?.winner).toBe('bot-900');
    expect(s.players['bot-900']?.score).toBeGreaterThan(0);
  });

  it('a human who buzzes first beats the bot', () => {
    const s = roomWithBot(scripted(0, 0.5));
    buzz(s, 'human', T0 + 10);
    applyJudgement(s, 'human', 'gesualdo', { directive: 'accept' }, T0 + 500);
    expect(s.reveal?.winner).toBe('human');
    expect(nextWake(s, T0 + 600)).toBeNull();
  });

  it('a bot neg locks it out and reading resumes', () => {
    const s = roomWithBot(scripted(0.99, 0, 0.0)); // doesn't know, guesses early
    expect(s.botPlans?.['bot-900']?.correct).toBe(false);
    const wake = nextWake(s, T0) as number;
    botTick(s, wake, () => 0);
    botTick(s, nextWake(s, wake) as number, () => 0);
    expect(s.lockedOut).toContain('bot-900');
    expect(s.phase).toBe('reading');
    // Next wake is now just the end of reading.
    const now = (nextWake(s, wake) as number) - 1;
    expect(nextWake(s, now)).toBeGreaterThan(now);
  });

  it('is never marked away and is not flagged as a bot on the wire', () => {
    const s = roomWithBot(scripted(0.99, 0.99));
    leave(s, 'bot-900', T0);
    expect(s.players['bot-900']?.connected).toBe(true);
    const view = snapshot(s, T0).players.find((p) => p.id === 'bot-900');
    expect(view).toMatchObject({ name: 'gesualdo_di_venosa', userId: 900 });
    expect(JSON.stringify(view)).not.toContain('bot":');
  });
});

describe('bot roster', () => {
  const sql = readFileSync(
    fileURLToPath(new URL('../migrations/0011_bots.sql', import.meta.url).href),
    'utf8',
  );

  it('has at least 120 unique, valid usernames', () => {
    const names = BOT_ROSTER.map((b) => b.username);
    expect(names.length).toBeGreaterThanOrEqual(120);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[a-z0-9_]{3,32}$/);
  });

  it('matches the seed migration', () => {
    for (const b of BOT_ROSTER) {
      expect(sql).toContain(`VALUES ('${b.username}', '!', 'bot'`);
      expect(sql).toContain(`SELECT id, ${b.elo}, ${b.wins}, ${b.losses},`);
    }
  });
});

describe('bot activity', () => {
  const bots = BOT_ROSTER.map((b, i) => ({ userId: 1000 + i, username: b.username, elo: b.elo }));

  it('plays distinct pairs of nearby bots', () => {
    const results = simulateBotMatches(bots, seededRandom(3), 4);
    expect(results).toHaveLength(4);
    const ids = results.flatMap((r) => [r.winnerId, r.loserId]);
    expect(new Set(ids).size).toBe(8);
  });

  it('moves 20 distinct bots per tick by default', () => {
    const results = simulateBotMatches(bots, seededRandom(7));
    expect(results).toHaveLength(BOT_MATCHES_PER_TICK);
    const ids = results.flatMap((r) => [r.winnerId, r.loserId]);
    expect(new Set(ids).size).toBe(20);
  });

  it('favours the truly stronger bot', () => {
    const pair = [
      { userId: 1, username: BOT_ROSTER[0]!.username, elo: 1000 },
      { userId: 2, username: 'not_in_roster', elo: 1000 },
    ];
    // Same current rating; the roster bot's true strength decides.
    const strong = BOT_ROSTER[0]!.elo > 1000;
    let wins = 0;
    const rand = seededRandom(11);
    for (let i = 0; i < 500; i++) {
      const [r] = simulateBotMatches(pair, rand, 1);
      if (r?.winnerId === 1) wins++;
    }
    if (strong) expect(wins).toBeGreaterThan(250);
    else expect(wins).toBeLessThan(250);
  });

  it('pickBotNear prefers free bots close in ELO', () => {
    const pick = pickBotNear(bots, 2400, new Set(), () => 0, 1);
    const closest = [...bots].sort((a, b) => Math.abs(a.elo - 2400) - Math.abs(b.elo - 2400))[0];
    expect(pick?.userId).toBe(closest?.userId);
    const busy = new Set([closest!.userId]);
    expect(pickBotNear(bots, 2400, busy, () => 0, 1)?.userId).not.toBe(closest?.userId);
  });
});

describe('bot ceiling', () => {
  const bots = [
    { userId: 1, elo: 218 },
    { userId: 2, elo: 900 },
    { userId: 3, elo: 2434 },
  ];

  it('does nothing while every bot is under the top human', () => {
    expect(botCeilingPlan(bots, 2500)).toEqual([]);
    expect(botCeilingPlan(bots, null)).toEqual([]);
  });

  it('rescales so the best bot sits just under the top human, keeping order', () => {
    const plan = botCeilingPlan(bots, 520);
    const after = new Map(bots.map((b) => [b.userId, b.elo]));
    for (const p of plan) after.set(p.userId, p.elo);
    expect(after.get(3)).toBe(520 - BOT_CEILING_MARGIN);
    expect(after.get(1)! < after.get(2)!).toBe(true);
    expect(after.get(2)! < after.get(3)!).toBe(true);
    expect(Math.max(...after.values())).toBeLessThan(520);
  });

  it('a tie with the top human is not allowed either', () => {
    const plan = botCeilingPlan([{ userId: 9, elo: 400 }], 400);
    expect(plan[0]?.elo).toBeLessThan(400);
  });

  it('still works when the top human is below every bot', () => {
    const plan = botCeilingPlan(bots, 150);
    expect(plan.every((p) => p.elo >= 100 && p.elo < 150)).toBe(true);
  });
});
