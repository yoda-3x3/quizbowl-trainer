/**
 * Practice home: pick a mode, see where you stand, see what you are drilling.
 *
 * The numbers are derived from the attempt log on every visit; nothing here is
 * a stored counter.
 */

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { all } from '../engine/log';
import { summary } from '../learn/derive';
import {
  Button,
  PillRow,
  Sheet,
  StatPill,
  pct,
  useSettings,
} from '../ui';
import { DIFFICULTY_LABELS, type AttemptEvent } from '../types';
import { useInstallState } from '../install';
import InstallButton from '../InstallButton';
import { useShortcuts } from '../shortcuts';
import { starredCount } from '../data/starred';
import { useAuth } from '../auth';
import { useChallengeBadge } from '../challenge/api';
import ResearchSection from '../research/ResearchSection';
import LayoutEditor from '../layout/LayoutEditor';
import { HOME_CARDS, HOME_IDS } from '../layout/cards';
import { useLayout, visibleCards } from '../layout/layout';

/**
 * Splits the visible cards into runs: plain mode buttons share a grid,
 * everything else (the primary Tossups card, the sheets) stands alone.
 */
export function groupCards(
  ids: readonly string[],
  gridIds: ReadonlySet<string> = new Set(MODE_IDS_FOR_GRID),
): Array<{ kind: 'grid' | 'block'; ids: string[] }> {
  const out: Array<{ kind: 'grid' | 'block'; ids: string[] }> = [];
  for (const id of ids) {
    const kind = gridIds.has(id) ? 'grid' : 'block';
    const last = out[out.length - 1];
    if (kind === 'grid' && last?.kind === 'grid') last.ids.push(id);
    else out.push({ kind, ids: [id] });
  }
  return out;
}

/**
 * Every practice destination. The bottom bar stays at four tabs, so the extra
 * modes live here: at 390px a five or six item bar stops being thumb-sized.
 */
export type PracticeMode =
  | 'tossup'
  | 'bonus'
  | 'starred'
  | 'ear'
  | 'vision'
  | 'import'
  | 'oac'
  | 'research'
  | 'lightning'
  | 'firstlines'
  | 'fastcalc'
  | 'coach'
  | 'rival'
  | 'challenge'
  | 'moderator';

interface ModeCard {
  mode: PracticeMode;
  title: string;
  body: string;
}

const MODES: readonly ModeCard[] = [
  {
    mode: 'tossup',
    title: 'Tossups',
    body: 'Pyramidal questions read word by word. Space buzzes, Enter submits, power counts.',
  },
  {
    mode: 'bonus',
    title: 'Bonuses',
    body: 'Three parts, ten points each, no clock. Good for converting what you already half know.',
  },
  {
    mode: 'starred',
    title: 'Starred',
    body: 'Replay the tossups you starred with S. Kept on this device until you unstar them.',
  },
  {
    mode: 'rival',
    title: 'AI Rival',
    body: 'Race a named practice AI on the same tossup. It buzzes just ahead of you and keeps pace as you improve.',
  },
  {
    mode: 'challenge',
    title: 'Challenge',
    body: 'Play a set, send the same set to a friend, and see who took each tossup.',
  },
  {
    mode: 'ear',
    title: 'Ear training',
    body: 'Name the work from a clip. The weakest category in most high school fine arts.',
  },
  {
    mode: 'vision',
    title: 'Vision trainer',
    body: 'Name the painting as its details appear one at a time. Only what a clue describes is shown.',
  },
  {
    mode: 'oac',
    title: 'OAC match',
    body: 'Ohio Academic Competition format: directed questions, the alphabet round, then tossups.',
  },
  {
    mode: 'lightning',
    title: 'Lightning',
    body: 'Sixty seconds of giveaways. Name as many answers from the last clue as you can.',
  },
  {
    mode: 'firstlines',
    title: 'First Lines',
    body: 'Only the opening sentence. Answer from the hardest clue, then see the rest.',
  },
  {
    mode: 'coach',
    title: 'Coach Mode',
    body: 'One clue at a time, at your pace. Buzz when sure and see which clue you know it on.',
  },
  {
    mode: 'fastcalc',
    title: 'Fast Calculations',
    body: 'Sixty seconds of quick math: products, percentages, slopes, polygon angles, unit conversions.',
  },
  {
    mode: 'moderator',
    title: 'Moderator',
    body: 'Read a game to a room from one screen: big text, word by word, and a scoreboard with undo.',
  },
  {
    mode: 'import',
    title: 'Import a packet',
    body: 'Play your own set from a file instead of the QB Reader bank.',
  },
];

/** Mode cards that render as plain grid buttons (Tossups has its own card). */
const MODE_IDS_FOR_GRID: readonly string[] = MODES.filter((m) => m.mode !== 'tossup').map((m) => m.mode);

export interface HomeProps {
  onStart(mode: PracticeMode): void;
  /** Jump to the Settings tab from the filter summary. */
  onOpenSettings(): void;
}

const INSTALL_DISMISSED_KEY = 'qbt.installPromptDismissed.v1';

function wasInstallPromptDismissed(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(INSTALL_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function markInstallPromptDismissed(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(INSTALL_DISMISSED_KEY, '1');
  } catch {
    /* localStorage can throw in private mode; dismissal is best-effort */
  }
}

export default function Home({ onStart, onOpenSettings }: HomeProps) {
  const [settings] = useSettings();
  const [events, setEvents] = useState<AttemptEvent[]>([]);
  const { canInstall, isIOS } = useInstallState();
  const [dismissed, setDismissed] = useState(wasInstallPromptDismissed);
  const showInstall = (canInstall || isIOS) && !dismissed;

  // Launch any mode by a letter (its first where free; Challenge is H and
  // Moderator is D because Coach Mode and Fast Calculations hold C and M).
  // Only active while this component is mounted, which is exactly when the
  // mode grid is on screen. Keys must stay unique.
  useShortcuts(
    useMemo(
      () => ({
        t: () => onStart('tossup'),
        b: () => onStart('bonus'),
        r: () => onStart('starred'),
        e: () => onStart('ear'),
        v: () => onStart('vision'),
        o: () => onStart('oac'),
        i: () => onStart('import'),
        l: () => onStart('lightning'),
        f: () => onStart('firstlines'),
        c: () => onStart('coach'),
        m: () => onStart('fastcalc'),
        h: () => onStart('challenge'),
        d: () => onStart('moderator'),
      }),
      [onStart],
    ),
  );

  const [starred, setStarred] = useState<number | null>(null);
  const auth = useAuth();
  const signedIn = auth.user !== null;
  const challengeTurn = useChallengeBadge(signedIn);
  const layout = useLayout('home');
  const visible = visibleCards(HOME_IDS, layout);
  const [customizing, setCustomizing] = useState(false);

  useEffect(() => {
    void all().then(setEvents);
    void starredCount().then(setStarred);
  }, []);

  const stats = useMemo(() => summary(events), [events]);

  const bandLow = DIFFICULTY_LABELS[settings.minDifficulty] ?? '?';
  const bandHigh = DIFFICULTY_LABELS[settings.maxDifficulty] ?? '?';
  const band =
    settings.minDifficulty === settings.maxDifficulty
      ? bandLow
      : `${bandLow} to ${bandHigh}`;

  const categories =
    settings.categories.length === 0
      ? 'all categories'
      : settings.categories.join(', ');

  const subcategories =
    settings.subcategories.length === 0
      ? null
      : settings.subcategories.join(', ');

  // Cards that are not plain mode buttons, keyed by their layout id.
  const blocks: Record<string, ReactNode> = {
    tossup: (
      <button
        type="button"
        className="mode-card mode-card--primary"
        data-tour="practice-start"
        onClick={() => onStart('tossup')}
      >
        <span className="mode-card--primary__eyebrow">
          new here? start with this
        </span>
        <span className="mode-card__title">Tossups</span>
        <span className="mode-card__body">
          Pyramidal questions read word by word. Space buzzes, Enter
          submits, power counts.
        </span>
      </button>
    ),
    research: <ResearchSection onOpen={() => onStart('research')} />,
    numbers: (
      <Sheet
        title="Your numbers"
        aside={
          <span className="tiny muted">
            {stats.heard === 0 ? 'no attempts yet' : `${stats.heard} attempts`}
          </span>
        }
      >
        <PillRow>
          <StatPill
            label="acc"
            value={pct(stats.accuracy)}
            tone={stats.accuracy >= 0.5 ? 'good' : 'neutral'}
          />
          <StatPill label="power" value={pct(stats.powerRate)} tone="gold" />
          <StatPill
            label="neg"
            value={pct(stats.negRate)}
            tone={stats.negRate > 0 ? 'bad' : 'neutral'}
          />
          <StatPill
            label="buzz pt"
            value={
              stats.meanBuzzFraction === null
                ? '-'
                : pct(stats.meanBuzzFraction)
            }
            title="Mean buzz point as a fraction of question length"
          />
          <StatPill label="pts" value={String(stats.points)} tone="accent" />
        </PillRow>
        {stats.heard === 0 ? (
          <p className="tiny muted">
            Every rep you play here becomes a real, permanent stat line —
            not just a score. Buzz on your first tossup above and this
            panel starts tracking your accuracy, power rate and buzz
            point, exactly like a tournament stat sheet.
          </p>
        ) : null}
      </Sheet>
    ),
    drilling: (
      <Sheet
        title="Drilling"
        aside={
          <Button variant="ghost" small onClick={onOpenSettings}>
            Change
          </Button>
        }
      >
        <p className="tiny">
          <span className="muted">difficulty</span> {band}
        </p>
        <p className="tiny">
          <span className="muted">categories</span> {categories}
        </p>
        {subcategories ? (
          <p className="tiny">
            <span className="muted">subcategories</span> {subcategories}
          </p>
        ) : null}
        <p className="tiny">
          <span className="muted">judge</span> strictness{' '}
          {settings.strictness} of 12
        </p>
      </Sheet>
    ),
  };

  return (
    <>
      <header className="topbar">
        <div>
          <h1 className="topbar__title">
            quizbowl <span className="muted">trainer</span>
          </h1>
          <p className="tiny muted" style={{ margin: '2px 0 0' }}>
            first we quiz, then we bowl
          </p>
        </div>
        <div className="topbar__right">
          <StatPill label="wpm" value={String(settings.wpm)} />
          <StatPill label="clock" value={`${settings.postBuzzSeconds}s`} />
        </div>
      </header>

      <div className="app__body">
        {showInstall ? (
          <Sheet
            title="Install the app"
            aside={
              <Button
                variant="ghost"
                small
                onClick={() => {
                  markInstallPromptDismissed();
                  setDismissed(true);
                }}
              >
                Dismiss
              </Button>
            }
          >
            <p className="tiny">
              Add Quizbowl Trainer to your home screen for offline practice,
              multiplayer rooms and packet import.
            </p>
            <InstallButton />
          </Sheet>
        ) : null}

        {customizing ? (
          <Sheet
            title="Customize this page"
            aside={
              <Button variant="ghost" small onClick={() => setCustomizing(false)}>
                Done
              </Button>
            }
          >
            <p className="tiny muted">
              Drag a card, or focus its handle and press Up or Down. The eye hides it.
              {signedIn ? ' Saved to your account.' : ' Saved on this device.'}
            </p>
            <LayoutEditor surface="home" cards={HOME_CARDS} />
          </Sheet>
        ) : null}

        {groupCards(visible).map((group) =>
          group.kind === 'grid' ? (
            <div className="mode-grid" key={group.ids.join(',')}>
              {group.ids.map((id) => {
                const m = MODES.find((x) => x.mode === id);
                if (!m) return null;
                const count =
                  m.mode === 'starred' ? starred : m.mode === 'challenge' && challengeTurn > 0 ? challengeTurn : null;
                return (
                  <button
                    key={m.mode}
                    type="button"
                    className="mode-card"
                    onClick={() => onStart(m.mode)}
                  >
                    <span className="mode-card__title">
                      {m.title}
                      {count !== null ? (
                        <span className={m.mode === 'challenge' ? 'badge-dot nums' : 'muted'}>
                          {m.mode === 'challenge' ? count : ` · ${count}`}
                        </span>
                      ) : null}
                    </span>
                    <span className="mode-card__body">{m.body}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <Fragment key={group.ids[0]}>{blocks[group.ids[0]!] ?? null}</Fragment>
          ),
        )}

        {visible.length === 0 ? (
          <p className="tiny muted">Every card is hidden. Use Customize to bring some back.</p>
        ) : null}

        {!customizing ? (
          <Button variant="ghost" small onClick={() => setCustomizing(true)}>
            Customize this page
          </Button>
        ) : null}
      </div>
    </>
  );
}
