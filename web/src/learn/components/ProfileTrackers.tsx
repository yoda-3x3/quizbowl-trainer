/**
 * Private trackers on your own profile: Neg Check, Buzz Tracker and Gap
 * Finder. They read this device's attempt log only (answer text never leaves
 * the device), and Profile mounts them only when you are looking at yourself.
 */

import { useEffect, useMemo, useState } from 'react';
import { Button, PillRow, Sheet, StatPill, pct } from '../../ui';
import { all } from '../../engine/log';
import { fetchServerPacket, listServerPackets, type ServerPacketEntry } from '../../packets';
import { DEPTH_BANDS, buzzTracker, gapFinder, negCheck, type BuzzSeries, type GapReport } from '../trackers';
import type { AttemptEvent } from '../../types';
import type { PracticeSetSpec } from './PracticeSet';
import { Bar } from '../tools/shared';
import '../tools/tools.css';

export default function ProfileTrackers({ onPlay }: { onPlay(spec: PracticeSetSpec): void }) {
  const [events, setEvents] = useState<AttemptEvent[] | null>(null);
  useEffect(() => {
    let live = true;
    all()
      .then((rows) => live && setEvents(rows))
      .catch(() => live && setEvents([]));
    return () => {
      live = false;
    };
  }, []);

  if (events === null) {
    return (
      <Sheet title="Your trackers">
        <p className="tiny muted">Reading your attempt log.</p>
      </Sheet>
    );
  }
  return (
    <>
      <NegCheckSheet events={events} />
      <BuzzTrackerSheet events={events} />
      <GapFinderSheet events={events} onPlay={onPlay} />
    </>
  );
}

const PRIVATE = <span className="tiny muted">only you see this</span>;

export function NegCheckSheet({ events }: { events: AttemptEvent[] }) {
  const r = useMemo(() => negCheck(events), [events]);
  const max = Math.max(1, ...r.byDepth);
  return (
    <Sheet title="Neg Check" aside={PRIVATE}>
      {r.negs === 0 ? (
        <p className="lt-empty">
          {r.tossups === 0
            ? 'No tossups on this device yet. Play some in Practice and this shows where and why you neg.'
            : `No negs in ${r.tossups} tossups. Clean buzzing.`}
        </p>
      ) : (
        <>
          <PillRow>
            <StatPill label="negs" value={String(r.negs)} tone="bad" />
            <StatPill label="neg rate" value={pct(r.negRate)} />
            <StatPill label="early" value={pct(r.earlyShare)} title="Share of negs in the first 40% of the question" />
          </PillRow>
          <div>
            <p className="tiny muted" style={{ margin: '0 0 6px' }}>
              How far into the question you negged
            </p>
            <div className="lt-hist" role="img" aria-label={`Negs by depth: ${r.byDepth.map((n, i) => `${DEPTH_BANDS[i]} ${n}`).join(', ')}`}>
              {r.byDepth.map((n, i) => (
                <div key={i} className="lt-hist__col">
                  <span className="lt-hist__label">{n}</span>
                  <span className="lt-hist__bar" style={{ height: `${(n / max) * 70}%` }} />
                  <span className="lt-hist__label">{DEPTH_BANDS[i]}</span>
                </div>
              ))}
            </div>
          </div>
          <ul className="lt-bars">
            {r.byCategory.slice(0, 6).map((c) => (
              <Bar key={c.category} name={c.category} value={`${c.negs} · ${pct(c.rate)}`} share={c.rate} tone="bad" />
            ))}
          </ul>
          {r.repeated.length > 0 ? (
            <>
              <p className="tiny muted" style={{ margin: 0 }}>
                Wrong answers you keep giving
              </p>
              <ul className="profile__list">
                {r.repeated.map((x) => (
                  <li key={x.given}>
                    <strong>“{x.given}”</strong> ×{x.count}
                    {x.answers.length > 0 ? <span className="tiny muted"> · was {x.answers.join('; ')}</span> : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </Sheet>
  );
}

function Spark({ s }: { s: BuzzSeries }) {
  const n = s.points.length;
  const pts = s.points
    .map((p, i) => (p === null ? null : { x: n > 1 ? (i / (n - 1)) * 100 : 50, y: p * 24 + 1 }))
    .filter((p): p is { x: number; y: number } => p !== null);
  const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const change = s.change;
  return (
    <div className="lt-spark">
      <span className="lt-bar__name">{s.category}</span>
      <svg viewBox="0 0 100 26" preserveAspectRatio="none" role="img" aria-label={`${s.category} buzz position by week`}>
        {pts.length > 1 ? <path className="lt-spark__line" d={path} /> : null}
        {pts.map((p, i) => (
          <circle key={i} className="lt-spark__dot" cx={p.x} cy={p.y} r={1.6} />
        ))}
      </svg>
      <span
        className={`lt-bar__value${change === null ? '' : change < 0 ? ' lt-spark__change--good' : change > 0 ? ' lt-spark__change--bad' : ''}`}
        title="Change in average buzz position, first week to latest; negative is earlier"
      >
        {change === null ? `${s.samples}` : `${change < 0 ? '−' : '+'}${Math.abs(Math.round(change * 100))}%`}
      </span>
    </div>
  );
}

export function BuzzTrackerSheet({ events }: { events: AttemptEvent[] }) {
  const [now] = useState(() => Date.now());
  const t = useMemo(() => buzzTracker(events, now, 8), [events, now]);
  return (
    <Sheet title="Buzz Tracker" aside={PRIVATE}>
      {t.series.length === 0 ? (
        <p className="lt-empty">
          No correct buzzes in the last 8 weeks on this device. Answer tossups in Practice and this
          charts where in the question you buzz, per category, week by week.
        </p>
      ) : (
        <>
          <p className="tiny muted" style={{ margin: 0 }}>
            Average share of the question read at a correct buzz, last 8 weeks. Higher on the chart
            is later; a negative change means you are buzzing earlier.
          </p>
          <div className="lt-stack">
            {t.series.slice(0, 8).map((s) => (
              <Spark key={s.category} s={s} />
            ))}
          </div>
        </>
      )}
    </Sheet>
  );
}

export function GapFinderSheet({ events, onPlay }: { events: AttemptEvent[]; onPlay(spec: PracticeSetSpec): void }) {
  const [packets, setPackets] = useState<ServerPacketEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string>('');
  const [report, setReport] = useState<{ name: string; report: GapReport } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let live = true;
    listServerPackets()
      .then((list) => live && setPackets(list.filter((p) => p.tossup_count > 0)))
      .catch((err: unknown) => {
        if (!live) return;
        setPackets([]);
        setError(err instanceof Error ? err.message : 'could not list packets');
      });
    return () => {
      live = false;
    };
  }, []);

  const analyse = async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const p = await fetchServerPacket(id);
      setReport({ name: p.name, report: gapFinder(p.data.tossups ?? [], events) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'could not load the packet');
    } finally {
      setLoading(false);
    }
  };

  const current = chosen || packets?.[0]?.id || '';
  const maxLoss = Math.max(1, ...(report?.report.rows.map((r) => r.expectedLoss) ?? [1]));

  return (
    <Sheet title="Gap Finder" aside={PRIVATE}>
      {packets === null ? (
        <p className="tiny muted">Loading packets.</p>
      ) : packets.length === 0 ? (
        <p className="lt-empty">
          {error ? `${error}. ` : ''}No imported packets yet. Import a real packet in Practice → Import a
          packet; Gap Finder then shows which of its categories would cost you the most points and
          builds a practice mix for them.
        </p>
      ) : (
        <>
          <div className="lt-row">
            <select
              className="field__input"
              value={current}
              onChange={(e) => {
                setChosen(e.target.value);
                setReport(null);
              }}
              aria-label="Packet"
              style={{ flex: '1 1 180px', minWidth: 0 }}
            >
              {packets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.tossup_count} tossups)
                </option>
              ))}
            </select>
            <Button small disabled={!current || loading} onClick={() => void analyse(current)}>
              {loading ? 'Reading' : 'Find gaps'}
            </Button>
          </div>
          {error ? <p className="banner banner--warn">{error}</p> : null}
          {report ? (
            <>
              <p className="tiny muted" style={{ margin: 0 }}>
                Expected points lost on {report.name}'s {report.report.total} tossups, from your accuracy
                per category (50% where you have under 5 tries).
              </p>
              <ul className="lt-bars">
                {report.report.rows.map((r) => (
                  <Bar
                    key={r.category}
                    name={`${r.category} · ${r.count}`}
                    value={`−${r.expectedLoss} pts · ${r.accuracy === null ? 'new' : pct(r.accuracy)}`}
                    share={r.expectedLoss / maxLoss}
                    tone="bad"
                  />
                ))}
              </ul>
              {report.report.mix.length > 0 ? (
                <Button
                  variant="primary"
                  block
                  onClick={() => onPlay({ title: 'Gap mix', mix: report.report.mix, count: 10 })}
                >
                  Practice this mix (10 tossups)
                </Button>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </Sheet>
  );
}
