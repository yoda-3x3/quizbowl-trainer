/**
 * Buzz effects: confetti on a power, a glow on a ten, a shake on a neg.
 *
 * Off unless turned on in Settings → Cosmetics. Under prefers-reduced-motion
 * nothing moves: a power and a ten become a still glow, a neg a still red
 * outline. Confetti is one short-lived canvas that removes itself.
 */

import { useEffect, type RefObject } from 'react';
import { getCosmetics, prefersReducedMotion } from './store';

export type BuzzEffect = 'power' | 'ten' | 'neg';

/** Which effect (if any) a resolved tossup earns. */
export function effectFor(points: number, powered: boolean): BuzzEffect | null {
  if (powered && points > 0) return 'power';
  if (points >= 10) return 'ten';
  if (points < 0) return 'neg';
  return null;
}

function flash(target: HTMLElement | null, cls: string, ms: number): void {
  if (!target) return;
  const classes = cls.split(' ');
  target.classList.remove(...classes);
  // Force a reflow so the animation restarts when the same class repeats.
  void target.offsetWidth;
  target.classList.add(...classes);
  window.setTimeout(() => target.classList.remove(...classes), ms);
}

function cssColor(name: string, fallback: string): string {
  try {
    const el = document.querySelector('.app') ?? document.documentElement;
    const v = getComputedStyle(el).getPropertyValue(name).trim();
    return v || fallback;
  } catch {
    return fallback;
  }
}

/** A single confetti burst from the top of the screen. */
export function confetti(): void {
  if (typeof document === 'undefined') return;
  const canvas = document.createElement('canvas');
  canvas.className = 'buzzfx-confetti';
  canvas.setAttribute('aria-hidden', 'true');
  const dpr = Math.min(1.5, window.devicePixelRatio || 1);
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  document.body.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }
  ctx.scale(dpr, dpr);
  const colors = [cssColor('--gold', '#f0c14b'), cssColor('--accent', '#f2994a'), cssColor('--good', '#66d17a'), cssColor('--ink', '#f3ede0')];
  const parts = Array.from({ length: 70 }, (_, i) => ({
    x: w / 2 + (Math.random() - 0.5) * w * 0.5,
    y: h * 0.2 + (Math.random() - 0.5) * 40,
    vx: (Math.random() - 0.5) * 9,
    vy: -4 - Math.random() * 7,
    r: Math.random() * Math.PI,
    vr: (Math.random() - 0.5) * 0.4,
    s: 4 + Math.random() * 5,
    c: colors[i % colors.length]!,
  }));
  const start = performance.now();
  const life = 1400;
  const step = (now: number) => {
    const t = now - start;
    ctx.clearRect(0, 0, w, h);
    ctx.globalAlpha = Math.max(0, 1 - t / life);
    for (const p of parts) {
      p.vy += 0.32;
      p.vx *= 0.99;
      p.x += p.vx;
      p.y += p.vy;
      p.r += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      ctx.restore();
    }
    if (t < life) requestAnimationFrame(step);
    else canvas.remove();
  };
  requestAnimationFrame(step);
}

/** Plays an effect on `target` (usually the question card), if enabled. */
export function playBuzzEffect(kind: BuzzEffect, target: HTMLElement | null): void {
  if (typeof window === 'undefined' || !getCosmetics().buzzEffects) return;
  const still = prefersReducedMotion();
  switch (kind) {
    case 'power':
      flash(target, 'buzzfx-glow buzzfx-glow--gold', 1600);
      if (!still) confetti();
      break;
    case 'ten':
      flash(target, 'buzzfx-glow', 1300);
      break;
    case 'neg':
      flash(target, still ? 'buzzfx-negline' : 'buzzfx-shake buzzfx-negline', 900);
      break;
  }
}

/**
 * Fires once per resolution: pass a key that changes per tossup (e.g. the
 * question id) and the effect earned, null while unresolved.
 */
export function useBuzzEffect(
  kind: BuzzEffect | null,
  key: string | null,
  target: RefObject<HTMLElement>,
): void {
  useEffect(() => {
    if (!kind || key === null) return;
    playBuzzEffect(kind, target.current);
    // Once per (key, kind).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, key]);
}
