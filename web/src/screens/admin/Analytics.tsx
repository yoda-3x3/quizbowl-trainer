/**
 * Admin Analytics tab: usage computed by the Worker from D1
 * (GET /api/admin/analytics, workers/room/analytics.ts).
 *
 * Ranges: the last hour or 24 hours by minute, or 7/30/90 days by UTC day.
 *
 * Fast by construction: one request per (range, bots); the last result for
 * each is kept in memory for the session, so flipping ranges back and forth
 * is instant; the server caches day views for 5 minutes and minute views for
 * 30 seconds, and Refresh asks it for a fresh copy (`fresh=1`). A minute view
 * reloads itself every minute while it is open. The tab paints skeleton
 * tiles immediately.
 *
 * Charts are plain SVG in the EloChart style (neutral ink marks, --line axis,
 * 10px tabular tick labels); the admin screen's own CSS turns those tokens
 * grayscale.
 */

import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Sheet } from '../../ui';
import type { AnalyticsReport, ChatSurface } from '../../../workers/room/analyticsTypes';

export type { AnalyticsReport };

/** Day ranges (7/30/90 UTC days). */
export const RANGES = [7, 30, 90] as const;
/** Minute ranges, as `${minutes}m`. */
export const MINUTE_RANGES = ['60m', '1440m'] as const;
export type Range = (typeof RANGES)[number] | (typeof MINUTE_RANGES)[number];
/** Every range the picker offers, in order. */
export const ALL_RANGES: readonly Range[] = [...MINUTE_RANGES, ...RANGES];

export function rangeLabel(r: Range): string {
  if (r === '60m') return 'Last hour';
  if (r === '1440m') return '24 hours';
  return `${r} days`;
}

export function isMinuteRange(r: Range): r is (typeof MINUTE_RANGES)[number] {
  return typeof r === 'string';
}

function rangeQuery(r: Range): string {
  return isMinuteRange(r) ? `minutes=${parseInt(r, 10)}` : `days=${r}`;
}

/** How often an open minute view reloads (the server caches it for 30 s). */
export const MINUTE_AUTO_REFRESH_MS = 60_000;

export const CF_WEB_ANALYTICS_URL = 'https://dash.cloudflare.com/?to=/:account/web-analytics';

// ---------------------------------------------------------------------------
// Data: one request, memoised per (days, bots) for the session
// ---------------------------------------------------------------------------

const memo = new Map<string, AnalyticsReport>();
const memoKey = (days: Range, bots: boolean) => `${days}:${bots ? 1 : 0}`;

/** Test hook: clear the in-memory results. */
export function __resetAnalyticsMemo(): void {
  memo.clear();
}

export async function fetchAnalytics(days: Range, bots: boolean, fresh = false): Promise<AnalyticsReport> {
  const qs = `${rangeQuery(days)}&bots=${bots ? 1 : 0}${fresh ? '&fresh=1' : ''}`;
  const res = await fetch(`/api/admin/analytics?${qs}`, { credentials: 'same-origin' });
  if (!res.ok) {
    let msg = `request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) msg = body.error;
    } catch {
      // non-JSON body
    }
    throw new Error(msg);
  }
  const report = (await res.json()) as AnalyticsReport;
  memo.set(memoKey(days, bots), report);
  return report;
}

function useAnalytics(days: Range, bots: boolean) {
  const [report, setReport] = useState<AnalyticsReport | null>(() => memo.get(memoKey(days, bots)) ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (fresh: boolean) => {
      setLoading(true);
      setError(null);
      try {
        setReport(await fetchAnalytics(days, bots, fresh));
      } catch (err) {
        setError(err instanceof Error ? err.message : 'failed to load');
      } finally {
        setLoading(false);
      }
    },
    [days, bots],
  );

  useEffect(() => {
    const cached = memo.get(memoKey(days, bots));
    setReport(cached ?? null);
    if (!cached) void load(false);
  }, [days, bots, load]);

  // A minute view keeps itself current while it is on screen.
  useEffect(() => {
    if (!isMinuteRange(days)) return;
    const id = setInterval(() => void load(false), MINUTE_AUTO_REFRESH_MS);
    return () => clearInterval(id);
  }, [days, load]);

  return { report, loading, error, refresh: () => load(true) };
}

// ---------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------

export default function AdminAnalytics() {
  const [days, setDays] = useState<Range>(7);
  const [bots, setBots] = useState(false);
  const { report, loading, error, refresh } = useAnalytics(days, bots);

  return (
    <Sheet
      title="Analytics"
      aside={
        <Button variant="ghost" small disabled={loading} onClick={() => void refresh()}>
          Refresh
        </Button>
      }
    >
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <div role="tablist" aria-label="Date range" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {ALL_RANGES.map((r) => (
            <button
              key={r}
              type="button"
              role="tab"
              aria-selected={days === r}
              onClick={() => setDays(r)}
              style={pillStyle(days === r)}
            >
              {rangeLabel(r)}
            </button>
          ))}
        </div>
        <label className="tiny" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={bots} onChange={(e) => setBots(e.target.checked)} />
          Include bots
        </label>
        <span className="tiny muted" aria-live="polite">
          {loading ? 'loading' : report ? `as of ${new Date(report.generatedAt).toLocaleTimeString()}` : ''}
        </span>
      </div>

      {error ? <p className="banner banner--warn">{error}</p> : null}

      {report ? <AnalyticsView report={report} /> : <AnalyticsSkeleton />}

      <PageViewsCard />
    </Sheet>
  );
}

function pillStyle(active: boolean): CSSProperties {
  return {
    padding: '4px 10px',
    borderRadius: 4,
    border: '1px solid var(--line)',
    background: active ? 'var(--accent, var(--surface-2, var(--panel-2)))' : 'var(--surface-2, var(--panel-2))',
    color: 'var(--ink)',
    fontWeight: active ? 600 : 400,
    cursor: 'pointer',
  };
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

const SECTIONS = ['Users & growth', 'Play activity', 'Chat & safety'] as const;

export function AnalyticsSkeleton() {
  return (
    <div aria-busy="true">
      {SECTIONS.map((s) => (
        <Section key={s} title={s}>
          <TileRow>
            {[0, 1, 2, 3].map((i) => (
              <Tile key={i} label="loading" value="—" skeleton />
            ))}
          </TileRow>
        </Section>
      ))}
    </div>
  );
}

function pct(n: number, d: number): string {
  return d > 0 ? `${Math.round((n / d) * 100)}%` : '—';
}
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const SURFACE_LABEL: Record<ChatSurface, string> = {
  lobby: 'Lobby',
  room: 'Rooms & matches',
  dm: 'DMs',
  group: 'Groups',
  team: 'Teams',
};

export function AnalyticsView({ report }: { report: AnalyticsReport }) {
  const { users: u, play: p, chat: c, range } = report;
  const days = range.dayStarts;
  const unit: Unit = range.unit ?? 'day';
  const byMinute = unit === 'minute';
  const per = byMinute ? 'per minute' : 'per day';
  const trailing = range.trailing ?? 7;
  const trailingLabel = byMinute ? `trailing ${trailing} min` : `trailing ${trailing} days`;
  const lastWau = u.wau[u.wau.length - 1] ?? 0;
  const avg = days.length ? sum(u.dau) / days.length : 0;
  const avgDau = byMinute ? Math.round(avg * 10) / 10 : Math.round(avg);
  const messagesPerDay = days.map((_, i) =>
    (Object.keys(c.messagesPerDay) as ChatSurface[]).reduce((a, s) => a + (c.messagesPerDay[s][i] ?? 0), 0),
  );
  const who = range.bots ? 'accounts (bots included)' : 'human accounts';

  return (
    <div>
      <Section title="Users & growth">
        <TileRow>
          <Tile label={`Total ${who}`} value={u.total} />
          <Tile label="New sign-ups" value={u.newInRange} />
          <Tile label="Active in range" value={u.activeInRange} />
          <Tile label={byMinute ? 'Avg active per minute' : 'Avg DAU'} value={avgDau} />
          <Tile label={byMinute ? `Active (last ${trailing} min)` : 'WAU (last 7 days)'} value={lastWau} />
          {byMinute ? null : (
            <>
              <Tile
                label="D1 retention"
                value={pct(u.retention.d1.retained, u.retention.d1.cohort)}
                note={`${u.retention.d1.retained} of ${u.retention.d1.cohort}`}
              />
              <Tile
                label="D7 retention"
                value={pct(u.retention.d7.retained, u.retention.d7.cohort)}
                note={`${u.retention.d7.retained} of ${u.retention.d7.cohort}`}
              />
            </>
          )}
          <Tile
            label={`Terms ${u.terms.currentVersion} accepted`}
            value={pct(u.terms.current, u.terms.current + u.terms.outdated + u.terms.never)}
            note={`${u.terms.outdated} outdated, ${u.terms.never} never; ${u.terms.acceptedInRange} in range`}
          />
          <Tile
            label="Team requests"
            value={u.teamRequests.inRange}
            note={`${u.teamRequests.approved} approved, ${u.teamRequests.rejected} rejected; ${u.teamRequests.pendingNow} pending now`}
          />
        </TileRow>
        <ChartCard
          title={`Active users ${per}`}
          legend={byMinute ? ['Active', `Active (${trailingLabel})`] : ['DAU', `WAU (${trailingLabel})`]}
        >
          <LineChart days={days} unit={unit} series={[u.dau, u.wau]} />
        </ChartCard>
        <ChartCard title={`Sign-ups ${per}`}>
          <BarChart days={days} unit={unit} values={u.signupsPerDay} />
        </ChartCard>
      </Section>

      <Section title="Play activity">
        <TileRow>
          <Tile label="Tossups answered" value={p.tossups.heard} />
          <Tile label="Accuracy" value={pct(p.tossups.correct, p.tossups.heard)} />
          <Tile label="Power rate" value={pct(p.tossups.powers, p.tossups.heard)} />
          <Tile label="Neg rate" value={pct(p.tossups.negs, p.tossups.heard)} />
          <Tile
            label="Avg buzz depth (correct)"
            value={p.buzzDepth.avgPermille === null ? '—' : `${Math.round(p.buzzDepth.avgPermille / 10)}%`}
            note={`of the question read, n=${p.buzzDepth.n}`}
          />
          <Tile label="Quick Play games" value={sum(p.quickPlayPerDay)} />
          <Tile label="Rooms opened" value={sum(p.roomsPerDay)} note="all rooms; not split by bots" />
          <Tile label="Tournament matches" value={sum(p.tournamentMatchesPerDay)} />
        </TileRow>
        <ChartCard title={`Tossups answered ${per}`}>
          <BarChart days={days} unit={unit} values={p.tossupsPerDay} />
        </ChartCard>
        <ChartCard title={`Games ${per}`} legend={['Quick Play', 'Rooms opened', 'Tournament matches']}>
          <LineChart days={days} unit={unit} series={[p.quickPlayPerDay, p.roomsPerDay, p.tournamentMatchesPerDay]} />
        </ChartCard>
        {p.topCategories.length ? (
          <ChartCard title="Top categories (questions heard)">
            <table className="tiny" style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={th}>Category</th>
                  <th style={thNum}>Heard</th>
                  <th style={thNum}>Accuracy</th>
                </tr>
              </thead>
              <tbody>
                {p.topCategories.map((cat) => (
                  <tr key={cat.category}>
                    <td style={td}>{cat.category}</td>
                    <td style={tdNum}>{cat.heard}</td>
                    <td style={tdNum}>{pct(cat.correct, cat.heard)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ChartCard>
        ) : null}
      </Section>

      <Section title="Chat & safety">
        <TileRow>
          <Tile label="Messages" value={sum(messagesPerDay)} />
          {(Object.keys(SURFACE_LABEL) as ChatSurface[]).map((s) => (
            <Tile key={s} label={SURFACE_LABEL[s]} value={sum(c.messagesPerDay[s])} />
          ))}
          <Tile label="Reports opened" value={sum(c.reportsOpenedPerDay)} />
          <Tile
            label="Reports resolved"
            value={sum(c.reportsResolvedPerDay)}
            note={`${c.resolutions.dismissed} dismissed, ${c.resolutions.deleted} deleted, ${c.resolutions.muted} muted`}
          />
          <Tile label="Open reports now" value={c.openReportsNow} />
          <Tile label="Muted now" value={c.mutedNow} />
        </TileRow>
        <ChartCard title={`Messages ${per}`}>
          <BarChart days={days} unit={unit} values={messagesPerDay} />
        </ChartCard>
        <ChartCard title={`Reports ${per}`} legend={['Opened', 'Resolved']}>
          <LineChart days={days} unit={unit} series={[c.reportsOpenedPerDay, c.reportsResolvedPerDay]} />
        </ChartCard>
      </Section>

      {report.omitted.length ? (
        <details className="tiny muted" style={{ marginTop: 8 }}>
          <summary>Not measured here</summary>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {report.omitted.map((o) => (
              <li key={o}>{o}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function PageViewsCard() {
  return (
    <div style={{ ...card, marginTop: 12 }}>
      <strong>Page views (Cloudflare)</strong>
      <p className="tiny muted" style={{ margin: '4px 0' }}>
        Page views and visitors come from Cloudflare Web Analytics, not from this app. Add the site under Web
        Analytics in the Cloudflare dashboard and set VITE_CF_BEACON_TOKEN at build time (see NOTES.md,
        "Analytics").
      </p>
      <a className="tiny" href={CF_WEB_ANALYTICS_URL} target="_blank" rel="noopener noreferrer">
        Open Cloudflare Web Analytics
      </a>
    </div>
  );
}

const card: CSSProperties = {
  padding: '8px 10px',
  border: '1px solid var(--line)',
  borderRadius: 6,
  background: 'var(--surface-2, var(--panel-2))',
};
const th: CSSProperties = { textAlign: 'left', borderBottom: '1px solid var(--line)', padding: '2px 4px' };
const thNum: CSSProperties = { ...th, textAlign: 'right' };
const td: CSSProperties = { padding: '2px 4px' };
const tdNum: CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ marginBottom: 14 }}>
      <h3 style={{ margin: '6px 0', fontSize: 14 }}>{title}</h3>
      {children}
    </section>
  );
}

function TileRow({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))', gap: 8 }}>
      {children}
    </div>
  );
}

function Tile({
  label,
  value,
  note,
  skeleton = false,
}: {
  label: string;
  value: number | string;
  note?: string;
  skeleton?: boolean;
}) {
  return (
    <div style={{ ...card, opacity: skeleton ? 0.5 : 1 }}>
      <div className="tiny muted">{label}</div>
      <div style={{ fontSize: 20, fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {note ? <div className="tiny muted">{note}</div> : null}
    </div>
  );
}

const DASHES = [undefined, '5 3', '1 3'];

function ChartCard({ title, legend, children }: { title: string; legend?: string[]; children: ReactNode }) {
  return (
    <div style={{ ...card, marginTop: 8 }}>
      <div className="tiny" style={{ fontWeight: 600, marginBottom: 4 }}>
        {title}
      </div>
      {children}
      {legend ? (
        <div className="tiny muted" style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 2 }}>
          {legend.map((l, i) => (
            <span key={l} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <svg width="18" height="6" aria-hidden="true">
                <line x1="0" x2="18" y1="3" y2="3" stroke="var(--ink)" strokeWidth="2" strokeDasharray={DASHES[i]} />
              </svg>
              {l}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// ---- SVG charts -------------------------------------------------------------

const W = 600;
const H = 140;
const PAD_L = 30;
const PAD_R = 8;
const PAD_T = 8;
const AXIS_H = 18;

type Unit = 'day' | 'minute';

/** Day buckets are UTC days (M/D); minute buckets show local clock time (HH:MM). */
function dayLabel(ms: number, unit: Unit = 'day'): string {
  const d = new Date(ms);
  if (unit === 'minute') {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

function unitWord(unit: Unit, n: number): string {
  return unit === 'minute' ? `${n} minutes` : `${n} days`;
}

function frame(max: number) {
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - AXIS_H;
  const top = Math.max(1, max);
  const yOf = (v: number) => PAD_T + plotH - (v / top) * plotH;
  return { plotW, plotH, top, yOf };
}

function Axes({
  days,
  unit,
  top,
  yOf,
  xOf,
}: {
  days: number[];
  unit: Unit;
  top: number;
  yOf(v: number): number;
  xOf(i: number): number;
}) {
  const step = Math.max(1, Math.ceil(days.length / 6));
  return (
    <>
      <line x1={PAD_L} x2={W - PAD_R} y1={yOf(0)} y2={yOf(0)} stroke="var(--line)" strokeWidth={1} />
      <text x={PAD_L - 4} y={yOf(top) + 4} style={tick} textAnchor="end">
        {top}
      </text>
      <text x={PAD_L - 4} y={yOf(0)} style={tick} textAnchor="end">
        0
      </text>
      {days.map((d, i) =>
        (i % step === 0 && days.length - 1 - i >= step / 2) || i === days.length - 1 ? (
          <text
            key={d}
            x={i === days.length - 1 ? Math.min(xOf(i) + 12, W - 1) : xOf(i)}
            y={H - 4}
            style={tick}
            textAnchor={i === days.length - 1 ? 'end' : 'middle'}
          >
            {dayLabel(d, unit)}
          </text>
        ) : null,
      )}
    </>
  );
}

const tick: CSSProperties = { fill: 'var(--ink-soft)', fontSize: 10, fontVariantNumeric: 'tabular-nums' };

export function BarChart({ days, values, unit = 'day' }: { days: number[]; values: number[]; unit?: Unit }) {
  const { plotW, top, yOf } = frame(Math.max(0, ...values));
  const slot = plotW / Math.max(1, days.length);
  const xOf = (i: number) => PAD_L + slot * i + slot / 2;
  const bw = Math.max(1, slot - 2);
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      role="img"
      aria-label={`${sum(values)} total over ${unitWord(unit, days.length)}, peak ${Math.max(0, ...values)}`}
    >
      {values.map((v, i) => (
        <rect key={i} x={xOf(i) - bw / 2} y={yOf(v)} width={bw} height={yOf(0) - yOf(v)} fill="var(--ink-soft)">
          <title>{`${dayLabel(days[i] ?? 0, unit)}: ${v}`}</title>
        </rect>
      ))}
      <Axes days={days} unit={unit} top={top} yOf={yOf} xOf={xOf} />
    </svg>
  );
}

export function LineChart({ days, series, unit = 'day' }: { days: number[]; series: number[][]; unit?: Unit }) {
  const { plotW, top, yOf } = frame(Math.max(0, ...series.flat()));
  const xOf = (i: number) => PAD_L + (days.length <= 1 ? plotW / 2 : (plotW * i) / (days.length - 1));
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      width="100%"
      role="img"
      aria-label={`${series.length} series over ${unitWord(unit, days.length)}`}
    >
      <Axes days={days} unit={unit} top={top} yOf={yOf} xOf={xOf} />
      {series.map((vals, s) => (
        <polyline
          key={s}
          fill="none"
          stroke="var(--ink)"
          strokeWidth={s === 0 ? 2 : 1.5}
          strokeDasharray={DASHES[s]}
          strokeLinejoin="round"
          points={vals.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(' ')}
        />
      ))}
    </svg>
  );
}
