import { useMemo, useRef, useState } from 'react';
import Tossup from '../../screens/Tossup';
import { snapshotSource } from '../../screens/Starred';
import VoiceToggles from '../../voice/VoiceToggles';
import { Button, Chip, ChipRow, Field, Sheet, TextInput, useSettings } from '../../ui';
import { CATEGORIES, DIFFICULTY_LABELS, type Category, type Tossup as TossupQ } from '../../types';
import { assemblePacket, packetToJson, packetToText, planPacket } from '../analysis';
import { friendlyMessage, randomTossups, sequential } from '../qbsearch';
import { ErrorState, Loading, ResearchScreen } from '../components';

export const PACKET_SIZES = [10, 20, 24] as const;
const DEFAULT_CATEGORIES: Category[] = CATEGORIES.filter((c) => c !== 'Pop Culture');
const YEAR_MIN = 1990;

export interface PacketOptions {
  categories: Category[];
  difficulties: number[];
  minYear?: number | undefined;
  maxYear?: number | undefined;
  size: number;
}

export interface BuiltPacket {
  tossups: TossupQ[];
  /** Categories that came back short of their share. */
  short: { category: Category; wanted: number; got: number }[];
}

/** One random-tossup request per category in the plan. */
export async function buildPacket(
  opts: PacketOptions,
  signal: AbortSignal,
  progress: (text: string) => void = () => {},
): Promise<BuiltPacket> {
  const plan = planPacket(opts.categories, opts.size);
  const fetched = await sequential(
    plan,
    async (p, i) => {
      progress(`Drawing ${p.category} (${i + 1} of ${plan.length})`);
      const tossups = await randomTossups(
        {
          categories: [p.category],
          difficulties: opts.difficulties,
          minYear: opts.minYear,
          maxYear: opts.maxYear,
          number: p.count,
          standardOnly: true,
        },
        { signal },
      );
      return { category: p.category, tossups: tossups.slice(0, p.count), wanted: p.count };
    },
    signal,
  );
  return {
    tossups: assemblePacket(fetched),
    short: fetched
      .filter((f) => f.tossups.length < f.wanted)
      .map((f) => ({ category: f.category, wanted: f.wanted, got: f.tossups.length })),
  };
}

/** Saves text as a file through a temporary link. No-op outside a browser. */
export function downloadFile(filename: string, text: string, type: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseYear(v: string): number | undefined {
  const n = Number(v);
  return v.trim() !== '' && Number.isInteger(n) && n >= YEAR_MIN && n <= 2100 ? n : undefined;
}

type Phase =
  | { kind: 'setup' }
  | { kind: 'building'; progress?: string }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; packet: BuiltPacket }
  | { kind: 'playing'; packet: BuiltPacket; round: number }
  | { kind: 'finished'; packet: BuiltPacket };

export default function PacketBuilderScreen({ onExit }: { onExit(): void }) {
  const [settings] = useSettings();
  const [categories, setCategories] = useState<Category[]>(DEFAULT_CATEGORIES);
  const [difficulties, setDifficulties] = useState<number[]>(() => {
    const out: number[] = [];
    for (let d = settings.minDifficulty; d <= settings.maxDifficulty; d++) out.push(d);
    return out;
  });
  const [minYear, setMinYear] = useState('');
  const [maxYear, setMaxYear] = useState('');
  const [size, setSize] = useState<number>(20);
  const [phase, setPhase] = useState<Phase>({ kind: 'setup' });
  const abort = useRef<AbortController | null>(null);

  const plan = useMemo(() => planPacket(categories, size), [categories, size]);
  const yearsBad =
    (minYear.trim() !== '' && parseYear(minYear) === undefined) ||
    (maxYear.trim() !== '' && parseYear(maxYear) === undefined);

  const title = `Quizbowl Trainer packet (${size} tossups)`;

  const build = async () => {
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setPhase({ kind: 'building' });
    try {
      const packet = await buildPacket(
        { categories, difficulties, minYear: parseYear(minYear), maxYear: parseYear(maxYear), size },
        ctrl.signal,
        (progress) => setPhase({ kind: 'building', progress }),
      );
      if (!ctrl.signal.aborted) setPhase({ kind: 'ready', packet });
    } catch (err) {
      if (!ctrl.signal.aborted) setPhase({ kind: 'error', message: friendlyMessage(err) });
    }
  };

  if (phase.kind === 'playing') {
    const packet = phase.packet;
    return (
      <Tossup
        key={phase.round}
        title={`Packet · ${packet.tossups.length}`}
        onExit={() => setPhase({ kind: 'ready', packet })}
        source={snapshotSource(packet.tossups, () => setPhase({ kind: 'finished', packet }))}
      />
    );
  }

  const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <ResearchScreen
      title="Packet Builder"
      onExit={() => {
        abort.current?.abort();
        onExit();
      }}
    >
      {phase.kind === 'setup' || phase.kind === 'error' ? (
        <>
          <Sheet title="Categories" aside={<span className="tiny muted">{categories.length} chosen</span>}>
            <ChipRow>
              {CATEGORIES.map((c) => (
                <Chip key={c} label={c} pressed={categories.includes(c)} onToggle={() => setCategories(toggle(categories, c))} />
              ))}
            </ChipRow>
          </Sheet>
          <Sheet title="Difficulty">
            <ChipRow>
              {Array.from({ length: 10 }, (_, i) => i + 1).map((d) => (
                <Chip
                  key={d}
                  label={DIFFICULTY_LABELS[d] ?? String(d)}
                  pressed={difficulties.includes(d)}
                  onToggle={() => setDifficulties(toggle(difficulties, d).sort((a, b) => a - b))}
                />
              ))}
            </ChipRow>
          </Sheet>
          <Sheet title="Years and length">
            <div className="research-form__row">
              <Field label="From year" htmlFor="packet-min-year">
                <TextInput id="packet-min-year" inputMode="numeric" placeholder="any" value={minYear} onChange={(e) => setMinYear(e.target.value)} />
              </Field>
              <Field label="To year" htmlFor="packet-max-year">
                <TextInput id="packet-max-year" inputMode="numeric" placeholder="any" value={maxYear} onChange={(e) => setMaxYear(e.target.value)} />
              </Field>
            </div>
            {yearsBad ? (
              <p className="tiny research-flag" style={{ margin: 0 }}>
                Years must be between {YEAR_MIN} and 2100, or blank.
              </p>
            ) : null}
            <ChipRow>
              {PACKET_SIZES.map((n) => (
                <Chip key={n} label={`${n} tossups`} pressed={size === n} onToggle={() => setSize(n)} />
              ))}
            </ChipRow>
            <p className="tiny muted" style={{ margin: 0 }}>
              {plan.map((p) => `${p.category} ${p.count}`).join(' · ') || 'Choose at least one category.'}
            </p>
          </Sheet>
          {phase.kind === 'error' ? <ErrorState message={phase.message} onRetry={() => void build()} /> : null}
          <Button
            variant="primary"
            block
            disabled={categories.length === 0 || difficulties.length === 0 || yearsBad}
            onClick={() => void build()}
          >
            Build packet
          </Button>
        </>
      ) : null}

      {phase.kind === 'building' ? <Loading label="Building your packet" progress={phase.progress} /> : null}

      {phase.kind === 'ready' || phase.kind === 'finished' ? (
        <PacketReady
          packet={phase.packet}
          finished={phase.kind === 'finished'}
          onPlay={() => setPhase({ kind: 'playing', packet: phase.packet, round: Date.now() })}
          onDownloadText={() => downloadFile('packet.txt', packetToText(phase.packet.tossups, title), 'text/plain')}
          onDownloadJson={() => downloadFile('packet.json', packetToJson(phase.packet.tossups, title), 'application/json')}
          onRebuild={() => setPhase({ kind: 'setup' })}
        />
      ) : null}
    </ResearchScreen>
  );
}

export function PacketReady({
  packet,
  finished = false,
  onPlay,
  onDownloadText,
  onDownloadJson,
  onRebuild,
}: {
  packet: BuiltPacket;
  finished?: boolean;
  onPlay(): void;
  onDownloadText(): void;
  onDownloadJson(): void;
  onRebuild(): void;
}) {
  if (packet.tossups.length === 0) {
    return (
      <Sheet title="Nothing came back">
        <p className="tiny muted" style={{ margin: 0 }}>
          No tossups match those settings. Widen the difficulty or years and build again.
        </p>
        <Button onClick={onRebuild}>Change settings</Button>
      </Sheet>
    );
  }
  return (
    <>
      <Sheet
        title={finished ? 'Packet finished' : 'Your packet'}
        aside={<span className="tiny muted">{packet.tossups.length} tossups</span>}
      >
        {packet.short.length > 0 ? (
          <p className="tiny research-flag" style={{ margin: 0 }}>
            Short: {packet.short.map((s) => `${s.category} ${s.got}/${s.wanted}`).join(', ')}.
          </p>
        ) : null}
        <VoiceToggles />
        <Button variant="primary" block onClick={onPlay}>
          {finished ? 'Play it again' : 'Play packet'}
        </Button>
        <div className="row">
          <Button small onClick={onDownloadText}>
            Download .txt
          </Button>
          <Button small onClick={onDownloadJson}>
            Download .json
          </Button>
          <Button small variant="ghost" onClick={onRebuild}>
            New packet
          </Button>
        </div>
      </Sheet>
      <Sheet title="Running order">
        <ol className="research-list">
          {packet.tossups.map((t, i) => (
            <li key={t.id} className="research-item">
              <div className="research-item__head">
                <span className="research-item__title">
                  {i + 1}. {t.category}
                </span>
                <span className="research-item__aside">{DIFFICULTY_LABELS[t.difficulty] ?? t.difficulty}</span>
              </div>
              <p className="tiny muted" style={{ margin: 0 }}>
                {t.subcategory} · {t.setName}
              </p>
            </li>
          ))}
        </ol>
      </Sheet>
    </>
  );
}
