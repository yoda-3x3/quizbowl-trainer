/**
 * Cosmetic preferences: animated backdrops, buzz effects and reading style.
 *
 * Its own small store (not the practice Settings) so a cosmetic never touches
 * how questions are read or judged. Persisted to localStorage on this device;
 * every read and write is wrapped because storage can throw in private mode.
 */

import { useEffect, useState } from 'react';

export type BackdropId = 'off' | 'stars' | 'aurora' | 'bokeh' | 'grid' | 'waves';
export type ReadFontId = 'theme' | 'serif' | 'sans' | 'display' | 'mono';

export interface Cosmetics {
  /** Animated layer over the theme. Off by default. */
  backdrop: BackdropId;
  /** Confetti on a power, a glow on a ten, a shake on a neg. */
  buzzEffects: boolean;
  /** Font for question text. 'theme' keeps the theme's own reading face. */
  readFont: ReadFontId;
  /** A soft highlight that rides along with the reading cursor. */
  followCursor: boolean;
  /** Large first letter on the question card. */
  dropCap: boolean;
}

export const BACKDROPS: ReadonlyArray<{ id: BackdropId; label: string }> = [
  { id: 'off', label: 'Off' },
  { id: 'stars', label: 'Stars' },
  { id: 'aurora', label: 'Aurora' },
  { id: 'bokeh', label: 'Bokeh' },
  { id: 'grid', label: 'Grid' },
  { id: 'waves', label: 'Waves' },
];

/**
 * Question fonts, all from faces the app already has (the theme's reading
 * and display fonts, or the system's own), so picking one downloads nothing.
 */
export const READ_FONTS: ReadonlyArray<{ id: ReadFontId; label: string; stack: string }> = [
  { id: 'theme', label: 'Theme', stack: 'var(--text-font, var(--font-read))' },
  { id: 'serif', label: 'Serif', stack: "Georgia, 'Iowan Old Style', 'Times New Roman', serif" },
  { id: 'sans', label: 'Sans', stack: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
  { id: 'display', label: 'Display', stack: 'var(--display-font, var(--font-ui))' },
  { id: 'mono', label: 'Mono', stack: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace" },
];

export const DEFAULT_COSMETICS: Cosmetics = {
  backdrop: 'off',
  buzzEffects: false,
  readFont: 'theme',
  followCursor: false,
  dropCap: false,
};

const KEY = 'qbt.cosmetics.v1';

export function normalizeCosmetics(raw: unknown): Cosmetics {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_COSMETICS };
  const r = raw as Record<string, unknown>;
  const backdrop = BACKDROPS.some((b) => b.id === r.backdrop) ? (r.backdrop as BackdropId) : 'off';
  const readFont = READ_FONTS.some((f) => f.id === r.readFont) ? (r.readFont as ReadFontId) : 'theme';
  return {
    backdrop,
    buzzEffects: r.buzzEffects === true,
    readFont,
    followCursor: r.followCursor === true,
    dropCap: r.dropCap === true,
  };
}

function load(): Cosmetics {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_COSMETICS };
    const text = localStorage.getItem(KEY);
    return normalizeCosmetics(text ? JSON.parse(text) : null);
  } catch {
    return { ...DEFAULT_COSMETICS };
  }
}

let current: Cosmetics = load();
const listeners = new Set<(c: Cosmetics) => void>();

export function getCosmetics(): Cosmetics {
  return current;
}

export function updateCosmetics(patch: Partial<Cosmetics>): Cosmetics {
  current = normalizeCosmetics({ ...current, ...patch });
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* lasts this session only */
  }
  for (const l of listeners) l(current);
  return current;
}

export function useCosmetics(): [Cosmetics, (patch: Partial<Cosmetics>) => void] {
  const [value, setValue] = useState<Cosmetics>(current);
  useEffect(() => {
    setValue(current);
    const l = (c: Cosmetics) => setValue(c);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return [value, updateCosmetics];
}

/** Test seam. */
export function __resetCosmetics(): void {
  current = { ...DEFAULT_COSMETICS };
  listeners.clear();
}

/** True when the OS asks for less motion. Safe outside a browser. */
export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  } catch {
    return false;
  }
}
