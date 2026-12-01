/**
 * Card layout for Practice home and your own profile: the order of the
 * cards and which ones are hidden.
 *
 * Pure helpers first (tested), then a small store: guests keep the layout in
 * localStorage; signed-in players also save it to their account
 * (PUT /api/me/layout) and get it back on any device. A guest layout is
 * uploaded the first time they sign in, unless the account already has one.
 */

import { useEffect, useState } from 'react';
import { getAuthState, useAuth } from '../auth';

export type Surface = 'home' | 'profile';

export interface Layout {
  order: string[];
  hidden: string[];
}

export interface CardDef {
  id: string;
  label: string;
}

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

/**
 * The effective order for these cards: the saved order for cards that still
 * exist, with any card added since slotted in right after the card that
 * precedes it by default (or first, if nothing does).
 */
export function resolveOrder(defaults: readonly string[], saved: Layout | null): string[] {
  if (!saved) return [...defaults];
  const known = new Set(defaults);
  const order = saved.order.filter((id, i, a) => known.has(id) && a.indexOf(id) === i);
  for (let i = 0; i < defaults.length; i++) {
    const id = defaults[i]!;
    if (order.includes(id)) continue;
    let at = 0;
    for (let k = i - 1; k >= 0; k--) {
      const pos = order.indexOf(defaults[k]!);
      if (pos >= 0) {
        at = pos + 1;
        break;
      }
    }
    order.splice(at, 0, id);
  }
  return order;
}

/** Visible cards, in order. */
export function visibleCards(defaults: readonly string[], saved: Layout | null): string[] {
  const hidden = new Set(saved?.hidden ?? []);
  return resolveOrder(defaults, saved).filter((id) => !hidden.has(id));
}

/** Moves one card up (delta -1) or down (+1); a no-op at either end. */
export function moveCard(order: readonly string[], id: string, delta: number): string[] {
  const from = order.indexOf(id);
  if (from < 0) return [...order];
  return moveIndex(order, from, from + delta);
}

/** Moves the card at `from` to index `to` (clamped). */
export function moveIndex(order: readonly string[], from: number, to: number): string[] {
  const out = [...order];
  if (from < 0 || from >= out.length) return out;
  const target = Math.max(0, Math.min(out.length - 1, to));
  if (target === from) return out;
  const [item] = out.splice(from, 1);
  out.splice(target, 0, item!);
  return out;
}

export function toggleHidden(hidden: readonly string[], id: string): string[] {
  return hidden.includes(id) ? hidden.filter((h) => h !== id) : [...hidden, id];
}

export function normalizeLayout(raw: unknown): Layout | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const ids = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(x)).slice(0, 40) : [];
  if (!Array.isArray(r.order)) return null;
  return { order: [...new Set(ids(r.order))], hidden: [...new Set(ids(r.hidden))] };
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

const KEY = 'qbt.layout.v1';
type Layouts = Partial<Record<Surface, Layout>>;

function readLocal(): Layouts {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Record<string, unknown> | null;
    const out: Layouts = {};
    for (const s of ['home', 'profile'] as const) {
      const l = normalizeLayout(raw?.[s]);
      if (l) out[s] = l;
    }
    return out;
  } catch {
    return {};
  }
}

function writeLocal(l: Layouts): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KEY, JSON.stringify(l));
  } catch {
    /* session only */
  }
}

let layouts: Layouts = readLocal();
const listeners = new Set<() => void>();
let syncedFor: number | null = null;
const timers: Partial<Record<Surface, ReturnType<typeof setTimeout>>> = {};

function emit(): void {
  for (const l of listeners) l();
}

function putRemote(surface: Surface, layout: Layout): Promise<unknown> {
  return fetch('/api/me/layout', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ surface, ...layout }),
  }).catch(() => null);
}

/** Pulls the account's layouts once per signed-in user; uploads guest ones the account lacks. */
async function syncFor(userId: number): Promise<void> {
  if (syncedFor === userId) return;
  syncedFor = userId;
  try {
    const res = await fetch('/api/me/layout', { credentials: 'same-origin' });
    if (!res.ok) return;
    const body = (await res.json()) as { layouts?: Record<string, unknown> };
    const next: Layouts = { ...layouts };
    for (const s of ['home', 'profile'] as const) {
      const remote = normalizeLayout(body.layouts?.[s]);
      if (remote) next[s] = remote;
      else if (layouts[s]) void putRemote(s, layouts[s]!);
    }
    layouts = next;
    writeLocal(layouts);
    emit();
  } catch {
    /* offline: keep the local copy */
  }
}

export function getLayout(surface: Surface): Layout | null {
  return layouts[surface] ?? null;
}

export function setLayout(surface: Surface, layout: Layout): void {
  layouts = { ...layouts, [surface]: layout };
  writeLocal(layouts);
  emit();
  if (getAuthState().user) {
    const t = timers[surface];
    if (t) clearTimeout(t);
    timers[surface] = setTimeout(() => void putRemote(surface, layout), 600);
  }
}

export function resetLayout(surface: Surface, defaults: readonly string[]): void {
  setLayout(surface, { order: [...defaults], hidden: [] });
}

/** The saved layout for a surface (null = default), kept live. */
export function useLayout(surface: Surface): Layout | null {
  const auth = useAuth();
  const [value, setValue] = useState<Layout | null>(() => getLayout(surface));
  const userId = auth.user?.id ?? null;
  useEffect(() => {
    const l = () => setValue(getLayout(surface));
    l();
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, [surface]);
  useEffect(() => {
    if (userId === null) {
      syncedFor = null;
      return;
    }
    void syncFor(userId);
  }, [userId]);
  return value;
}

/** Test seam. */
export function __resetLayouts(): void {
  layouts = {};
  syncedFor = null;
  listeners.clear();
}
