/**
 * Challenge a friend: play a set of tossups, send the same set to an in-app
 * friend, and compare tossup by tossup once they have played it.
 *
 * Signed-in only and friends only (the server checks both). Their score on
 * a set stays hidden until you have played it yourself.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip, ChipRow, Sheet, filtersFrom, useSettings } from '../ui';
import { useAuth } from '../auth';
import { TossupQueue } from '../data/qbreader';
import Tossup from '../screens/Tossup';
import { parseQuestion } from '../engine/power';
import { chatApi } from '../chat/api';
import type { FriendView } from '../../workers/room/chatTypes';
import {
  compareChallenge,
  type ChallengeDetail,
  type ChallengeResult,
  type ChallengeSummary,
  type ChallengeTossup,
} from '../../workers/room/challengeCore';
import { openTermsGate } from '../TermsGate';
import type { AttemptEvent, Tossup as TossupQuestion } from '../types';
import {
  ChallengeApiError,
  challengeApi,
  fromChallengeTossup,
  notifyChallengesChanged,
  resultFromEvent,
  toChallengeTossup,
} from './api';
import '../play.css';

type View =
  | { kind: 'list' }
  | { kind: 'loading-set' }
  | { kind: 'play'; tossups: TossupQuestion[]; challengeId: number | null }
  | { kind: 'send'; tossups: ChallengeTossup[]; results: ChallengeResult[] }
  | { kind: 'detail'; id: number };

const SIZES = [3, 5, 10] as const;

export default function ChallengeScreen({ onExit }: { onExit(): void }) {
  const auth = useAuth();
  const [view, setView] = useState<View>({ kind: 'list' });
  const [size, setSize] = useState<number>(5);
  const [error, setError] = useState<string | null>(null);
  const [settings] = useSettings();

  const startNew = async () => {
    setError(null);
    setView({ kind: 'loading-set' });
    const queue = new TossupQueue(filtersFrom(settings));
    const set: TossupQuestion[] = [];
    for (let i = 0; i < size; i++) {
      const t = await queue.next();
      if (t && !set.some((x) => x.id === t.id)) set.push(t);
    }
    if (set.length === 0) {
      setError('No tossups came back. Check the network or widen the filters in Settings.');
      setView({ kind: 'list' });
      return;
    }
    setView({ kind: 'play', tossups: set, challengeId: null });
  };

  if (view.kind === 'play') {
    return (
      <SetPlayer
        tossups={view.tossups}
        title={view.challengeId === null ? 'Challenge: your run' : 'Challenge'}
        onQuit={() => setView({ kind: 'list' })}
        onDone={async (results) => {
          if (view.challengeId === null) {
            setView({ kind: 'send', tossups: view.tossups.map(toChallengeTossup), results });
            return;
          }
          try {
            await challengeApi.submit(view.challengeId, results);
            notifyChallengesChanged();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not save your run.');
          }
          setView({ kind: 'detail', id: view.challengeId });
        }}
      />
    );
  }

  return (
    <>
      <header className="topbar">
        <h1 className="topbar__title">Challenge</h1>
        <div className="topbar__right">
          {view.kind !== 'list' ? (
            <Button variant="ghost" small onClick={() => setView({ kind: 'list' })}>
              All challenges
            </Button>
          ) : null}
          <Button variant="ghost" small onClick={onExit}>
            Done
          </Button>
        </div>
      </header>
      <div className="app__body">
        {error ? <p className="banner banner--warn">{error}</p> : null}
        {!auth.user ? (
          <Sheet title="Challenge a friend">
            <p className="tiny">
              Play a set of tossups, send it to a friend, and see who took each one. Sign in from Settings, and
              add friends in Chat, to start.
            </p>
          </Sheet>
        ) : view.kind === 'send' ? (
          <SendSet
            tossups={view.tossups}
            results={view.results}
            onSent={(id) => setView({ kind: 'detail', id })}
            onDiscard={() => setView({ kind: 'list' })}
          />
        ) : view.kind === 'detail' ? (
          <Detail
            id={view.id}
            onPlay={(d) =>
              setView({ kind: 'play', tossups: d.tossups.map(fromChallengeTossup), challengeId: d.id })
            }
            onHidden={() => setView({ kind: 'list' })}
          />
        ) : (
          <>
            <Sheet title="New challenge">
              <p className="tiny muted">
                Play a fresh set from your current filters first. Then pick a friend to send the same set to.
              </p>
              <ChipRow>
                {SIZES.map((n) => (
                  <Chip key={n} label={`${n} tossups`} pressed={size === n} onToggle={() => setSize(n)} />
                ))}
              </ChipRow>
              <Button variant="primary" block disabled={view.kind === 'loading-set'} onClick={() => void startNew()}>
                {view.kind === 'loading-set' ? 'Loading the set' : 'Play the set'}
              </Button>
            </Sheet>
            <ChallengeList onOpen={(id) => setView({ kind: 'detail', id })} />
          </>
        )}
      </div>
    </>
  );
}

/** Plays a fixed list of tossups through the normal tossup screen. */
function SetPlayer({
  tossups,
  title,
  onQuit,
  onDone,
}: {
  tossups: TossupQuestion[];
  title: string;
  onQuit(): void;
  onDone(results: ChallengeResult[]): void;
}) {
  const idx = useRef(0);
  const results = useRef<ChallengeResult[]>([]);
  const done = useRef(false);
  const source = useMemo(
    () => ({
      next: async () => tossups[idx.current++] ?? null,
      onResolved: (e: AttemptEvent) => {
        results.current.push(resultFromEvent(e));
      },
      onEnd: () => {
        if (done.current) return;
        done.current = true;
        // A skipped-past tossup still needs a line: count it as no answer.
        const out = tossups.map(
          (t, i) =>
            results.current[i] ?? {
              buzzWordIndex: null,
              totalWords: parseQuestion(t.questionSanitized).words.length,
              points: 0,
              directive: null,
            },
        );
        onDone(out);
      },
    }),
    [onDone, tossups],
  );
  return <Tossup onExit={onQuit} source={source} title={title} />;
}

function SendSet({
  tossups,
  results,
  onSent,
  onDiscard,
}: {
  tossups: ChallengeTossup[];
  results: ChallengeResult[];
  onSent(id: number): void;
  onDiscard(): void;
}) {
  const [friends, setFriends] = useState<FriendView[] | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; terms: boolean } | null>(null);
  const total = results.reduce((s, r) => s + r.points, 0);

  useEffect(() => {
    chatApi
      .friends()
      .then((b) => setFriends(b.friends))
      .catch(() => setFriends([]));
  }, []);

  const send = async () => {
    if (pick === null) return;
    setBusy(true);
    setError(null);
    try {
      const r = await challengeApi.send(pick, tossups, results);
      notifyChallengesChanged();
      onSent(r.challenge.id);
    } catch (err) {
      setError({
        text: err instanceof Error ? err.message : 'Could not send.',
        terms: err instanceof ChallengeApiError && err.reason === 'terms',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="Send your set">
      <p className="tiny">
        You scored <strong className="nums">{total}</strong> on {tossups.length} tossups. Your friend won't see
        your score until they have played the set.
      </p>
      {friends === null ? (
        <p className="tiny muted">Loading friends.</p>
      ) : friends.length === 0 ? (
        <p className="tiny muted">No friends yet. Add friends from the Chat tab, then send a challenge.</p>
      ) : (
        <ChipRow>
          {friends.map((f) => (
            <Chip key={f.userId} label={f.username} pressed={pick === f.userId} onToggle={() => setPick(f.userId)} />
          ))}
        </ChipRow>
      )}
      {error ? (
        <p className="banner banner--warn">
          {error.text}{' '}
          {error.terms ? (
            <Button small variant="ghost" onClick={openTermsGate}>
              Review &amp; accept
            </Button>
          ) : null}
        </p>
      ) : null}
      <div className="row">
        <Button variant="primary" disabled={pick === null || busy} onClick={() => void send()}>
          {busy ? 'Sending' : 'Send challenge'}
        </Button>
        <Button variant="ghost" onClick={onDiscard} disabled={busy}>
          Discard
        </Button>
      </div>
    </Sheet>
  );
}

function statusText(c: ChallengeSummary): string {
  if (c.status === 'your_turn') return 'your turn';
  if (c.status === 'their_turn') return `waiting for ${c.peer.username}`;
  return `${c.myTotal ?? 0} – ${c.theirTotal ?? 0}`;
}

export function ChallengeList({ onOpen }: { onOpen(id: number): void }) {
  const [list, setList] = useState<ChallengeSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    challengeApi
      .list()
      .then((b) => {
        setList(b.challenges);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load challenges.'));
  }, []);

  useEffect(() => {
    load();
    window.addEventListener('qbt:challenges', load);
    return () => window.removeEventListener('qbt:challenges', load);
  }, [load]);

  const yours = (list ?? []).filter((c) => c.status === 'your_turn');
  const rest = (list ?? []).filter((c) => c.status !== 'your_turn');

  return (
    <Sheet title="Your challenges" aside={yours.length > 0 ? <span className="badge-dot nums">{yours.length}</span> : undefined}>
      {error ? <p className="banner banner--warn">{error}</p> : null}
      {list === null ? (
        <p className="tiny muted">Loading.</p>
      ) : list.length === 0 ? (
        <p className="tiny muted">No challenges yet.</p>
      ) : (
        <ul className="challenge-list">
          {[...yours, ...rest].map((c) => (
            <li key={c.id}>
              <button type="button" className="challenge-row" onClick={() => onOpen(c.id)}>
                <span className="challenge-row__who">
                  {c.direction === 'sent' ? 'to' : 'from'} <strong>{c.peer.username}</strong>
                  <span className="tiny muted"> · {c.n} tossups</span>
                </span>
                <span className={`challenge-row__status challenge-row__status--${c.status}`}>{statusText(c)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function depthText(r: ChallengeResult | null): string {
  if (!r) return '–';
  const pts = r.points > 0 ? `+${r.points}` : String(r.points);
  if (r.buzzWordIndex === null) return pts;
  return `${pts} @${Math.round(((r.buzzWordIndex + 1) / Math.max(1, r.totalWords)) * 100)}%`;
}

function Detail({ id, onPlay, onHidden }: { id: number; onPlay(d: ChallengeDetail): void; onHidden(): void }) {
  const [d, setD] = useState<ChallengeDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      challengeApi
        .get(id)
        .then((b) => setD(b.challenge))
        .catch((err) => setError(err instanceof Error ? err.message : 'Could not load.'));
    void load();
    window.addEventListener('qbt:challenges', load);
    return () => window.removeEventListener('qbt:challenges', load);
  }, [id]);

  if (error) return <p className="banner banner--warn">{error}</p>;
  if (!d) return <p className="tiny muted">Loading.</p>;

  const cmp = compareChallenge(d.tossups, d.mine, d.theirs);
  const peer = d.peer.username;

  return (
    <Sheet
      title={`${d.direction === 'sent' ? 'You vs' : 'From'} ${peer}`}
      aside={
        <Button
          small
          variant="ghost"
          onClick={() => {
            void challengeApi.hide(d.id).then(() => {
              notifyChallengesChanged();
              onHidden();
            });
          }}
        >
          Remove
        </Button>
      }
    >
      {d.status === 'your_turn' ? (
        <>
          <p className="tiny">
            {peer} sent you {d.n} tossups. Play them to see how you compare; their score stays hidden until you
            finish.
          </p>
          <Button variant="primary" block onClick={() => onPlay(d)}>
            Play the set
          </Button>
        </>
      ) : (
        <>
          <div className="rival-score">
            <div className="rival-score__side">
              <span className="rival-score__label">You</span>
              <strong className="nums">{cmp.myTotal}</strong>
            </div>
            <div className="rival-score__side">
              <span className="rival-score__label">{peer}</span>
              <strong className="nums">{d.status === 'done' ? cmp.theirTotal : '…'}</strong>
            </div>
          </div>
          {d.status === 'done' ? (
            <p className="tiny">
              <strong>
                {cmp.winner === 'me' ? 'You win' : cmp.winner === 'them' ? `${peer} wins` : 'A tie'}
              </strong>{' '}
              · tossups taken {cmp.myWins}–{cmp.theirWins}
            </p>
          ) : (
            <p className="tiny muted">Waiting for {peer} to play the set.</p>
          )}
          <table className="challenge-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Answer</th>
                <th>You</th>
                <th>{peer}</th>
              </tr>
            </thead>
            <tbody>
              {cmp.rows.map((r) => (
                <tr key={r.index} className={r.winner === 'me' ? 'is-mine' : r.winner === 'them' ? 'is-theirs' : undefined}>
                  <td className="nums">{r.index + 1}</td>
                  <td>
                    {r.answer}
                    <span className="tiny muted"> · {r.category}</span>
                  </td>
                  <td className="nums">{depthText(r.mine)}</td>
                  <td className="nums">{d.status === 'done' ? depthText(r.theirs) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="tiny muted">@ is how much of the question was read at the buzz. Earlier wins a tie.</p>
        </>
      )}
    </Sheet>
  );
}
