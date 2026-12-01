/**
 * Fast Calculations: quick-math problems of the kind science and math
 * tossups ask for in the five seconds after a buzz.
 *
 * Pure and deterministic: every problem comes from a seeded RNG, so a seed
 * reproduces a round exactly (tests rely on that). Answers are always
 * non-negative and either whole or at most two decimal places, which keeps
 * the input a plain decimal keypad on a phone: no minus key, no fractions
 * required (though a typed fraction is still accepted).
 */

export type ProblemKind =
  | 'product'
  | 'quotient'
  | 'percent'
  | 'slope'
  | 'angle'
  | 'average'
  | 'units';

export const PROBLEM_KINDS: readonly ProblemKind[] = [
  'product',
  'quotient',
  'percent',
  'slope',
  'angle',
  'average',
  'units',
];

export interface Problem {
  kind: ProblemKind;
  /** What to show, e.g. "37 × 8". */
  prompt: string;
  answer: number;
  /** Unit of the answer, shown next to the input ("degrees", "cm"). */
  unit?: string;
}

/** A uniform float in [0, 1). */
export type Rng = () => number;

/** mulberry32: tiny, fast, and good enough for picking practice numbers. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer in [lo, hi], both inclusive. */
export function randInt(rng: Rng, lo: number, hi: number): number {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

/** Kills float dust like 0.1 + 0.2 so answers compare exactly. */
function tidy(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function fmt(n: number): string {
  return String(tidy(n));
}

// ---------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------

function product(rng: Rng): Problem {
  const twoByTwo = rng() < 0.35;
  const a = twoByTwo ? randInt(rng, 11, 39) : randInt(rng, 12, 99);
  const b = twoByTwo ? randInt(rng, 11, 29) : randInt(rng, 3, 9);
  return { kind: 'product', prompt: `${a} × ${b}`, answer: a * b };
}

function quotient(rng: Rng): Problem {
  const b = randInt(rng, 3, 19);
  const q = randInt(rng, 4, 60);
  return { kind: 'quotient', prompt: `${b * q} ÷ ${b}`, answer: q };
}

const PERCENTS = [5, 10, 12.5, 15, 20, 25, 30, 40, 50, 60, 75, 80, 120, 150] as const;

function percent(rng: Rng): Problem {
  const p = pick(rng, PERCENTS);
  // Smallest n with p * n / 100 whole, then a random multiple of it.
  let step = 1;
  while (!Number.isInteger(tidy((p * step) / 100))) step++;
  const lo = Math.max(1, Math.ceil(20 / step));
  const hi = Math.max(lo, Math.floor(400 / step));
  const n = step * randInt(rng, lo, hi);
  return { kind: 'percent', prompt: `${fmt(p)}% of ${n}`, answer: tidy((p * n) / 100) };
}

function slope(rng: Rng): Problem {
  // dx in {1, 2, 4, 5} keeps dy / dx a terminating decimal of two places or fewer.
  const dx = pick(rng, [1, 2, 4, 5] as const);
  const dy = randInt(rng, 1, 12);
  const x1 = randInt(rng, -6, 6);
  const y1 = randInt(rng, -9, 9);
  const pts = `(${x1}, ${y1}) and (${x1 + dx}, ${y1 + dy})`;
  return { kind: 'slope', prompt: `slope of the line through ${pts}`, answer: tidy(dy / dx) };
}

const POLYGON_NAMES: Record<number, string> = {
  3: 'triangle',
  4: 'quadrilateral',
  5: 'pentagon',
  6: 'hexagon',
  7: 'heptagon',
  8: 'octagon',
  9: 'nonagon',
  10: 'decagon',
  12: 'dodecagon',
};

function polygonName(n: number): string {
  return POLYGON_NAMES[n] ?? `${n}-gon`;
}

/** Sides whose regular interior and exterior angles are whole degrees. */
const WHOLE_ANGLE_SIDES = [3, 4, 5, 6, 8, 9, 10, 12, 15, 18, 20, 24, 30, 36] as const;

function angle(rng: Rng): Problem {
  const variant = randInt(rng, 0, 2);
  if (variant === 0) {
    const n = randInt(rng, 3, 20);
    return {
      kind: 'angle',
      prompt: `sum of the interior angles of a ${polygonName(n)}`,
      answer: (n - 2) * 180,
      unit: 'degrees',
    };
  }
  const n = pick(rng, WHOLE_ANGLE_SIDES);
  if (variant === 1) {
    return {
      kind: 'angle',
      prompt: `each interior angle of a regular ${polygonName(n)}`,
      answer: ((n - 2) * 180) / n,
      unit: 'degrees',
    };
  }
  return {
    kind: 'angle',
    prompt: `each exterior angle of a regular ${polygonName(n)}`,
    answer: 360 / n,
    unit: 'degrees',
  };
}

function average(rng: Rng): Problem {
  const count = randInt(rng, 3, 5);
  const mean = randInt(rng, 12, 90);
  // Deviations that sum to zero give a whole-number mean by construction.
  for (let attempt = 0; attempt < 20; attempt++) {
    const devs: number[] = [];
    for (let i = 0; i < count - 1; i++) devs.push(randInt(rng, -11, 11));
    const last = -devs.reduce((a, d) => a + d, 0);
    if (Math.abs(last) > 11) continue;
    const values = [...devs, last].map((d) => mean + d);
    return {
      kind: 'average',
      prompt: `mean of ${values.join(', ')}`,
      answer: mean,
    };
  }
  const values = Array.from({ length: count }, () => mean);
  return { kind: 'average', prompt: `mean of ${values.join(', ')}`, answer: mean };
}

interface Conversion {
  from: string;
  to: string;
  factor: number;
  /** Candidate input values. */
  values(rng: Rng): number;
}

const CONVERSIONS: readonly Conversion[] = [
  { from: 'km', to: 'm', factor: 1000, values: (r) => randInt(r, 1, 19) / 2 },
  { from: 'm', to: 'cm', factor: 100, values: (r) => randInt(r, 1, 40) / 4 },
  { from: 'kg', to: 'g', factor: 1000, values: (r) => randInt(r, 1, 19) / 2 },
  { from: 'L', to: 'mL', factor: 1000, values: (r) => randInt(r, 1, 19) / 4 },
  { from: 'hours', to: 'minutes', factor: 60, values: (r) => randInt(r, 1, 16) / 2 },
  { from: 'minutes', to: 'seconds', factor: 60, values: (r) => randInt(r, 2, 30) },
  { from: 'days', to: 'hours', factor: 24, values: (r) => randInt(r, 2, 14) },
  { from: 'feet', to: 'inches', factor: 12, values: (r) => randInt(r, 2, 20) },
  { from: 'yards', to: 'feet', factor: 3, values: (r) => randInt(r, 4, 60) },
  { from: 'inches', to: 'cm', factor: 2.54, values: (r) => randInt(r, 1, 20) },
  { from: 'miles', to: 'feet', factor: 5280, values: (r) => randInt(r, 1, 4) },
  { from: 'gallons', to: 'quarts', factor: 4, values: (r) => randInt(r, 2, 30) },
];

function units(rng: Rng): Problem {
  // One in five is a temperature, the rest a straight factor.
  if (rng() < 0.2) {
    const c = 5 * randInt(rng, -4, 20);
    const f = (c * 9) / 5 + 32;
    if (f >= 0) {
      return { kind: 'units', prompt: `${c} °C in °F`, answer: f, unit: '°F' };
    }
  }
  const conv = pick(rng, CONVERSIONS);
  const v = conv.values(rng);
  return {
    kind: 'units',
    prompt: `${fmt(v)} ${conv.from} in ${conv.to}`,
    answer: tidy(v * conv.factor),
    unit: conv.to,
  };
}

const GENERATORS: Record<ProblemKind, (rng: Rng) => Problem> = {
  product,
  quotient,
  percent,
  slope,
  angle,
  average,
  units,
};

/** One problem of `kind`, or of a random kind. */
export function generateProblem(rng: Rng, kind?: ProblemKind): Problem {
  return GENERATORS[kind ?? pick(rng, PROBLEM_KINDS)](rng);
}

/** `count` problems from `seed`, never the same prompt twice in a row. */
export function generateProblems(seed: number, count: number): Problem[] {
  const rng = createRng(seed);
  const out: Problem[] = [];
  while (out.length < count) {
    const p = generateProblem(rng);
    if (out.length > 0 && out[out.length - 1]!.prompt === p.prompt) continue;
    out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Checking
// ---------------------------------------------------------------------------

/**
 * Reads a typed number: "1,200", "2.5", ".75", "3/4", "-3", and tolerates a
 * trailing unit or degree sign ("135°", "25 cm"). null when it isn't one.
 */
export function parseNumeric(input: string): number | null {
  const s = input
    .trim()
    .replace(/,(?=\d{3}\b)/g, '')
    .replace(/\s*(?:°\s*[a-z]?|%|[a-z]+)\s*$/i, '')
    .trim();
  if (s.length === 0) return null;
  const frac = /^(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (frac) {
    const den = Number(frac[2]);
    return den === 0 ? null : Number(frac[1]) / den;
  }
  if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function checkNumeric(input: string, answer: number): boolean {
  const n = parseNumeric(input);
  if (n === null) return false;
  return Math.abs(n - answer) <= 1e-6 * Math.max(1, Math.abs(answer));
}
