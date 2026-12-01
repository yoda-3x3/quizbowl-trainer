/**
 * Settings: pace, post-buzz clock, difficulty band, category filters, judge
 * strictness, and the local data controls.
 *
 * Everything is written through `useSettings`, which persists to localStorage
 * inside a try/catch. Storage throws in private mode and when site data is
 * blocked, so a failed write degrades to in-memory settings and says so rather
 * than breaking the screen.
 */

import { useEffect, useReducer, useState, type KeyboardEvent } from 'react';
import {
  DIFFICULTY_LABELS,
} from '../types';
import { STRICTNESS_RANGE } from '../engine/judge';
import { clear as clearLog, isEphemeral } from '../engine/log';
import {
  cacheCounts,
  clearCache,
  isCacheEphemeral,
  type CacheCounts,
} from '../data/cache';
import {
  Button,
  CategoryPicker,
  Chip,
  ChipRow,
  Sheet,
  SliderField,
  POST_BUZZ_RANGE,
  THEMES,
  WPM_RANGE,
  resetSettings,
  settingsArePersisted,
  useSettings,
  type ThemeId,
} from '../ui';
import { THEME_VISUALS } from '../ThemeBackdrop';
import { useAuth } from '../auth';
import { useMyRating, type RatingPublic } from '../rank';
import { visualForRank } from '../rankVisuals';
import RankBadge from '../RankBadge';
import { openProfile } from '../profile';
import SignIn from './SignIn';
import SignUp from './SignUp';
import VoiceToggles from '../voice/VoiceToggles';
import ChatSettings from '../chat/ChatSettings';
import { startTour } from '../tour/tourStore';
import TeamPicker from '../TeamPicker';
import CosmeticsSettings from '../cosmetics/CosmeticsSettings';
import LayoutSettings from '../layout/LayoutSettings';
import {
  choiceIsValid,
  fetchMyTeam,
  initialTeamPicker,
  pickerChoice,
  requestTeam,
  setMyTeam,
  teamErrorText,
  teamPickerReducer,
  type MyTeam,
} from '../teams';

type AuthView = 'none' | 'signin' | 'signup';

export interface SettingsProps {
  /** Opens the admin dashboard. Provided by `App`; omitted in tests. */
  onOpenAdmin?(): void;
}

export default function Settings({ onOpenAdmin }: SettingsProps) {
  const [settings, set] = useSettings();
  const [counts, setCounts] = useState<CacheCounts | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [authView, setAuthView] = useState<AuthView>('none');
  const auth = useAuth();
  const myRating = useMyRating(auth.user !== null);

  useEffect(() => {
    void cacheCounts().then(setCounts);
  }, []);

  const strictnessWord =
    settings.strictness <= 2
      ? 'lenient'
      : settings.strictness >= 10
        ? 'strict'
        : 'standard';

  return (
    <>
      <header className="topbar">
        <h1 className="topbar__title">Settings</h1>
      </header>

      <div className="app__body">
        {!settingsArePersisted() ? (
          <p className="banner banner--warn">
            Settings cannot be saved in this browser, so these choices last for
            this session only.
          </p>
        ) : null}

        {authView === 'signin' ? (
          <SignIn
            onDone={() => setAuthView('none')}
            onCancel={() => setAuthView('none')}
            onSwitchToSignUp={() => setAuthView('signup')}
          />
        ) : authView === 'signup' ? (
          <SignUp
            onDone={() => setAuthView('none')}
            onCancel={() => setAuthView('none')}
            onSwitchToSignIn={() => setAuthView('signin')}
          />
        ) : (
          <Sheet title="Account">
            {auth.loading ? (
              <p className="tiny muted">Checking account.</p>
            ) : auth.user ? (
              <>
                <p className="tiny">
                  Signed in as <strong>{auth.user.username}</strong>
                  {auth.user.role === 'admin' ? ' (admin)' : ''}.
                </p>
                {myRating.rating ? (
                  <RankBadge rating={myRating.rating} />
                ) : myRating.loading ? (
                  <p className="tiny muted">Loading rank.</p>
                ) : null}
                <div className="row">
                  <Button small onClick={() => openProfile(auth.user?.id ?? 0)}>
                    Your profile
                  </Button>
                  <Button
                    small
                    variant="ghost"
                    onClick={() => {
                      void auth.signOut();
                    }}
                  >
                    Sign out
                  </Button>
                  {auth.user.role === 'admin' && onOpenAdmin ? (
                    <Button small variant="ghost" onClick={onOpenAdmin}>
                      Admin dashboard
                    </Button>
                  ) : null}
                </div>
              </>
            ) : (
              <>
                <p className="tiny muted">
                  An account is optional. Signing in lets you use the same
                  profile across devices.
                </p>
                <div className="row">
                  <Button small onClick={() => setAuthView('signin')}>
                    Sign in
                  </Button>
                  <Button small variant="ghost" onClick={() => setAuthView('signup')}>
                    Sign up
                  </Button>
                </div>
              </>
            )}
          </Sheet>
        )}

        {auth.user && authView === 'none' ? <TeamSettings key={auth.user.id} /> : null}

        {/* Signed-in only; renders nothing otherwise. */}
        <ChatSettings />

        <Sheet title="Reading">
          <SliderField
            label="words per minute"
            value={settings.wpm}
            min={WPM_RANGE.min}
            max={WPM_RANGE.max}
            step={5}
            format={(n) => `${n} wpm`}
            hint="Pacing is weighted by word length, so this is an average rather than a fixed delay per word."
            onChange={(wpm) => set({ wpm })}
          />
          <SliderField
            label="seconds after a buzz"
            value={settings.postBuzzSeconds}
            min={POST_BUZZ_RANGE.min}
            max={POST_BUZZ_RANGE.max}
            format={(n) => `${n}s`}
            hint="Real quizbowl gives about five seconds."
            onChange={(postBuzzSeconds) => set({ postBuzzSeconds })}
          />
        </Sheet>

        <Sheet title="Voice">
          <VoiceToggles explain />
        </Sheet>

        <Sheet title="Difficulty">
          <SliderField
            label="easiest"
            value={settings.minDifficulty}
            min={0}
            max={10}
            format={(n) => `${n} / ${DIFFICULTY_LABELS[n] ?? ''}`}
            onChange={(minDifficulty) => set({ minDifficulty })}
          />
          <SliderField
            label="hardest"
            value={settings.maxDifficulty}
            min={0}
            max={10}
            format={(n) => `${n} / ${DIFFICULTY_LABELS[n] ?? ''}`}
            hint="High school play sits at 3 to 5. The band is reordered automatically if you cross the two over."
            onChange={(maxDifficulty) => set({ maxDifficulty })}
          />
        </Sheet>

        <Sheet title="Categories">
          <CategoryPicker
            value={settings}
            onChange={({ categories, subcategories }) =>
              set({ categories, subcategories })
            }
          />
        </Sheet>

        <Sheet title="Judging">
          <SliderField
            label="strictness"
            value={settings.strictness}
            min={STRICTNESS_RANGE.lenient}
            max={STRICTNESS_RANGE.strict}
            format={(n) => `${n} / ${strictnessWord}`}
            hint="Lower is more forgiving. The middle of the range behaves identically, so move it to the ends to feel a difference. Typo tolerance comes from the answerline itself, not from this."
            onChange={(strictness) => set({ strictness })}
          />
        </Sheet>

        <Sheet title="Theme">
          <p className="tiny muted">
            Each named theme anchors on a public-domain painting. Classic is
            the default dark palette with no backdrop.
          </p>
          <ThemePicker
            value={settings.theme}
            onPick={(theme) => set({ theme })}
          />
          <RankBackdropToggle
            on={settings.rankBackdrop}
            rating={myRating.rating}
            onToggle={() => set({ rankBackdrop: !settings.rankBackdrop })}
          />
          <p className="tiny muted">Achievement style on profiles</p>
          <ChipRow>
            <Chip
              label="Icons ◈ ⚡ ♛"
              pressed={settings.achievementGlyphs === 'icons'}
              onToggle={() => set({ achievementGlyphs: 'icons' })}
            />
            <Chip
              label="Kanji 百 千 萬"
              pressed={settings.achievementGlyphs === 'kanji'}
              onToggle={() => set({ achievementGlyphs: 'kanji' })}
            />
          </ChipRow>
        </Sheet>

        <CosmeticsSettings />

        <LayoutSettings />

        <Sheet title="Data">
          <p className="tiny muted">
            {counts
              ? `${counts.tossups} tossups and ${counts.bonuses} bonuses cached for offline play.`
              : 'Counting the offline cache.'}
          </p>
          {isEphemeral() || isCacheEphemeral() ? (
            <p className="banner banner--warn">
              Local storage is unavailable, so history and the offline cache
              live in memory for this session only.
            </p>
          ) : null}
          <div className="row">
            <Button
              small
              onClick={() => {
                void clearCache().then(() => {
                  setCounts({ tossups: 0, bonuses: 0 });
                  setNotice('Offline cache cleared.');
                });
              }}
            >
              Clear offline cache
            </Button>
            <Button
              small
              variant="ghost"
              onClick={() => {
                resetSettings();
                setNotice('Settings reset to defaults.');
              }}
            >
              Reset settings
            </Button>
          </div>
          <div className="row">
            {confirmClear ? (
              <>
                <Button
                  small
                  variant="danger"
                  onClick={() => {
                    void clearLog().then(() => {
                      setConfirmClear(false);
                      setNotice('Practice history deleted.');
                    });
                  }}
                >
                  Yes, delete my history
                </Button>
                <Button
                  small
                  variant="ghost"
                  onClick={() => setConfirmClear(false)}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                small
                variant="danger"
                onClick={() => setConfirmClear(true)}
              >
                Delete practice history
              </Button>
            )}
          </div>
          {confirmClear ? (
            <p className="tiny muted">
              Every statistic is derived from the attempt log, so deleting it
              resets accuracy, power rate and the Learn tab. This cannot be
              undone.
            </p>
          ) : null}
          {notice ? <p className="tiny muted">{notice}</p> : null}
        </Sheet>

        <Sheet title="Help & legal">
          <div className="row">
            <Button small onClick={startTour}>
              Replay tutorial
            </Button>
            <a className="btn btn--ghost btn--sm" href="#/terms">
              Terms of Service
            </a>
            <a className="btn btn--ghost btn--sm" href="#/contact">
              Contact &amp; feedback
            </a>
          </div>
        </Sheet>
      </div>
    </>
  );
}

/**
 * Six labelled swatches, including Classic. The swatch IS the painting,
 * cropped square; Classic shows a flat colour chip because it has no
 * backdrop. Picker is a radiogroup for keyboard users: tab lands on the
 * current pick, arrow keys move, Enter / Space commits.
 */
function ThemePicker({
  value,
  onPick,
}: {
  value: ThemeId;
  onPick(next: ThemeId): void;
}) {
  const ids = THEMES.map((t) => t.id);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, id: ThemeId) => {
    const idx = ids.indexOf(id);
    if (idx < 0) return;
    let next = idx;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % ids.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
      next = (idx - 1 + ids.length) % ids.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = ids.length - 1;
    else return;
    e.preventDefault();
    const nextId = ids[next];
    if (nextId) onPick(nextId);
  };

  return (
    <div
      className="theme-picker"
      role="radiogroup"
      aria-label="Theme"
      style={{
        display: 'grid',
        gap: 8,
        gridTemplateColumns: 'repeat(auto-fit, minmax(118px, 1fr))',
      }}
    >
      {THEMES.map((t) => {
        const selected = t.id === value;
        const image = t.id === 'classic' ? null : THEME_VISUALS[t.id].image;
        return (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onPick(t.id)}
            onKeyDown={(e) => onKey(e, t.id)}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              padding: 6,
              borderRadius: 'var(--radius)',
              border: `1px solid ${selected ? 'var(--accent)' : 'var(--line)'}`,
              background: 'var(--panel-2)',
              color: 'var(--ink)',
              cursor: 'pointer',
              outline: 'none',
              boxShadow: selected
                ? '0 0 0 2px color-mix(in srgb, var(--accent) 45%, transparent)'
                : 'none',
              transition:
                'border-color var(--dur-fast) var(--ease-standard), box-shadow var(--dur-fast) var(--ease-standard)',
            }}
          >
            <span
              aria-hidden="true"
              data-theme-swatch={t.id}
              style={{
                display: 'block',
                width: '100%',
                aspectRatio: '1 / 1',
                borderRadius: 4,
                border: '1px solid var(--line)',
                background:
                  image !== null
                    ? `center / cover no-repeat url(${image})`
                    : 'linear-gradient(135deg, #171c23 0%, #2a323d 100%)',
              }}
            />
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                lineHeight: 1.2,
              }}
            >
              {t.label}
            </span>
            <span className="tiny muted" style={{ lineHeight: 1.35 }}>
              {t.caption}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Opt-out for the rank backdrop. Signed-in players see the backdrop their
 * tier has unlocked (with the theme's own palette and fonts still applied);
 * turning it off brings the theme's painting back.
 */
function RankBackdropToggle({
  on,
  rating,
  onToggle,
}: {
  on: boolean;
  rating: RatingPublic | null;
  onToggle(): void;
}) {
  const visual = rating ? visualForRank(rating.rank) : null;
  return (
    <div className="rank-backdrop-toggle">
      <ChipRow>
        <Chip label="Rank backdrop" pressed={on} onToggle={onToggle} />
      </ChipRow>
      <p className="tiny muted">
        {visual
          ? `${visual.tier} unlocks: ${visual.backdrop.credit ?? 'a quiet ' + visual.tier.toLowerCase() + ' wash'}. Climb the ranks to unlock richer backdrops and loading screens.`
          : 'Sign in and play rated matches to unlock a backdrop for your rank.'}
      </p>
    </div>
  );
}

/**
 * The signed-in player's team: current team or "No team", a pending request
 * awaiting review, Change (the same picker as sign-up) and Leave team.
 */
export function TeamSettings({ initial = null }: { initial?: MyTeam | null }) {
  const [mine, setMine] = useState<MyTeam | null>(initial);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [picker, dispatch] = useReducer(teamPickerReducer, initialTeamPicker);
  const choice = pickerChoice(picker);

  useEffect(() => {
    if (initial) return;
    let live = true;
    fetchMyTeam()
      .then((m) => {
        if (live) setMine(m);
      })
      .catch((err: unknown) => {
        if (live) setLoadError(err instanceof Error ? err.message : 'failed to load');
      });
    return () => {
      live = false;
    };
  }, [initial]);

  const reload = async () => {
    setMine(await fetchMyTeam());
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (choice.kind === 'request') {
        await requestTeam(choice.request);
        setNotice("Thanks. We'll review it and add it to the list.");
      } else {
        await setMyTeam(choice.kind === 'team' ? choice.team.id : null);
      }
      await reload();
      setEditing(false);
      dispatch({ type: 'reset' });
    } catch (err) {
      setError(teamErrorText(err instanceof Error ? err.message : 'Could not save.'));
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await setMyTeam(null);
      await reload();
      setConfirmLeave(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not leave the team.');
    } finally {
      setBusy(false);
    }
  };

  const pending = mine?.request && mine.request.status === 'pending' ? mine.request : null;

  return (
    <Sheet title="Team">
      {loadError ? (
        <p className="banner banner--warn">{loadError}</p>
      ) : !mine ? (
        <p className="tiny muted">Loading team.</p>
      ) : (
        <>
          <p className="tiny">
            {mine.team ? (
              <>
                Your team: <strong>{mine.team.name}</strong>
              </>
            ) : (
              'No team'
            )}
          </p>
          {pending ? (
            <p className="tiny muted">Waiting for review: {pending.name}</p>
          ) : null}

          {editing ? (
            <>
              <TeamPicker
                state={picker}
                dispatch={(action) => {
                  setError(null);
                  dispatch(action);
                }}
                error={error}
                disabled={busy}
              />
              <div className="row">
                <Button
                  small
                  variant="primary"
                  disabled={busy || !choiceIsValid(choice)}
                  onClick={() => void save()}
                >
                  {busy ? 'Saving…' : 'Save'}
                </Button>
                <Button
                  small
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setError(null);
                    dispatch({ type: 'reset' });
                  }}
                >
                  Cancel
                </Button>
              </div>
            </>
          ) : confirmLeave ? (
            <>
              <p className="tiny muted">
                You can join again later from this section.
              </p>
              <div className="row">
                <Button small variant="danger" disabled={busy} onClick={() => void leave()}>
                  {busy ? 'Leaving…' : 'Yes, leave team'}
                </Button>
                <Button
                  small
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setConfirmLeave(false)}
                >
                  Cancel
                </Button>
              </div>
            </>
          ) : (
            <div className="row">
              <Button
                small
                onClick={() => {
                  setEditing(true);
                  setNotice(null);
                }}
              >
                Change
              </Button>
              {mine.team ? (
                <Button
                  small
                  variant="ghost"
                  onClick={() => {
                    setConfirmLeave(true);
                    setNotice(null);
                  }}
                >
                  Leave team
                </Button>
              ) : null}
            </div>
          )}
          {error && !editing ? <p className="banner banner--warn">{error}</p> : null}
          {notice ? <p className="tiny muted">{notice}</p> : null}
        </>
      )}
    </Sheet>
  );
}
