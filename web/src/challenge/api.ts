/**
 * REST client for /api/challenges (workers/room/challenges.ts), plus the
 * "your turn" badge. Same-origin cookie session, JSON both ways.
 *
 * The chat hub sends {t:'challenges'} when a friend sends or answers one;
 * ChatProvider re-broadcasts that as a window event (CHALLENGES_EVENT) so the
 * badge refreshes without its own socket.
 */

import { useEffect, useState } from 'react';
import type {
  ChallengeDetail,
  ChallengeResult,
  ChallengeSummary,
  ChallengeTossup,
} from '../../workers/room/challengeCore';
import type { AttemptEvent, Tossup } from '../types';

export const CHALLENGES_EVENT = 'qbt:challenges';

export class ChallengeApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason: string | null = null,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: { method: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? 'GET',
    credentials: 'same-origin',
    ...(init?.body !== undefined
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }
      : {}),
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    let reason: string | null = null;
    try {
      const b = (await res.json()) as { error?: unknown; reason?: unknown };
      if (typeof b.error === 'string' && b.error) msg = b.error;
      if (typeof b.reason === 'string') reason = b.reason;
    } catch {
      /* not JSON */
    }
    throw new ChallengeApiError(msg, res.status, reason);
  }
  return (await res.json()) as T;
}

export const challengeApi = {
  list: () => call<{ challenges: ChallengeSummary[]; yourTurn: number }>('/api/challenges'),
  get: (id: number) => call<{ challenge: ChallengeDetail }>(`/api/challenges/${id}`),
  send: (toUserId: number, tossups: ChallengeTossup[], results: ChallengeResult[]) =>
    call<{ challenge: ChallengeSummary }>('/api/challenges', { method: 'POST', body: { toUserId, tossups, results } }),
  submit: (id: number, results: ChallengeResult[]) =>
    call<{ challenge: ChallengeDetail }>(`/api/challenges/${id}/results`, { method: 'POST', body: { results } }),
  hide: (id: number) => call<{ ok: true }>(`/api/challenges/${id}/hide`, { method: 'POST', body: {} }),
};

/** A played tossup as a challenge result (numbers only). */
export function resultFromEvent(e: AttemptEvent): ChallengeResult {
  return {
    buzzWordIndex: e.buzzWordIndex,
    totalWords: e.totalWords,
    points: e.points,
    directive: e.directive,
  };
}

/** Strips a Tossup down to what a challenge stores. */
export function toChallengeTossup(t: Tossup): ChallengeTossup {
  return {
    id: t.id,
    question: t.question,
    questionSanitized: t.questionSanitized,
    answer: t.answer,
    answerSanitized: t.answerSanitized,
    category: t.category,
    subcategory: t.subcategory,
    difficulty: t.difficulty,
    setName: t.setName,
    setYear: t.setYear,
    packetNumber: t.packetNumber,
    questionNumber: t.questionNumber,
    source: t.source,
  };
}

export function fromChallengeTossup(t: ChallengeTossup): Tossup {
  return { ...t, category: t.category as Tossup['category'] };
}

/** Tells every badge to refetch (also fired by ChatProvider on the hub event). */
export function notifyChallengesChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHALLENGES_EVENT));
}

/** How many received challenges are waiting on you. 0 when signed out. */
export function useChallengeBadge(signedIn: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!signedIn) {
      setCount(0);
      return;
    }
    let alive = true;
    const load = () => {
      challengeApi
        .list()
        .then((b) => {
          if (alive) setCount(b.yourTurn);
        })
        .catch(() => {
          /* offline or signed out: keep the last count */
        });
    };
    load();
    window.addEventListener(CHALLENGES_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(CHALLENGES_EVENT, load);
    };
  }, [signedIn]);
  return count;
}
