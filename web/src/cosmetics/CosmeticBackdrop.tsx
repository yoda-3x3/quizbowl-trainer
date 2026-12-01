/**
 * The animated cosmetic layer, plus the reading-style switches.
 *
 * Backdrops sit just above the theme painting (same fixed, pointer-event
 * transparent layer at z-index -1 inside the isolated .app) and below every
 * panel. Aurora and Grid are pure CSS. Stars, Bokeh and Waves are one small
 * canvas capped at ~24 fps and 1.5x pixel density, paused while the tab is
 * hidden. Under prefers-reduced-motion each draws a single still frame.
 *
 * Reading style is applied as data attributes on <html> so cosmetics.css can
 * restyle every question surface (.read) without touching the screens.
 */

import { useEffect, useRef } from 'react';
import { READ_FONTS, prefersReducedMotion, useCosmetics, type BackdropId } from './store';
import './cosmetics.css';

export default function CosmeticBackdrop() {
  const [c] = useCosmetics();

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const stack = READ_FONTS.find((f) => f.id === c.readFont)?.stack;
    if (c.readFont !== 'theme' && stack) {
      root.dataset.readFont = c.readFont;
      root.style.setProperty('--qbt-read-font', stack);
    } else {
      delete root.dataset.readFont;
      root.style.removeProperty('--qbt-read-font');
    }
    if (c.followCursor) root.dataset.readFollow = '';
    else delete root.dataset.readFollow;
    if (c.dropCap) root.dataset.readDropcap = '';
    else delete root.dataset.readDropcap;
  }, [c.readFont, c.followCursor, c.dropCap]);

  if (c.backdrop === 'off') return null;
  if (c.backdrop === 'aurora' || c.backdrop === 'grid') {
    return (
      <div className={`cosmetic-backdrop cosmetic-backdrop--${c.backdrop}`} aria-hidden="true" data-cosmetic-backdrop={c.backdrop}>
        <div className="cosmetic-backdrop__layer" />
      </div>
    );
  }
  return <CanvasBackdrop kind={c.backdrop} />;
}

type CanvasKind = Exclude<BackdropId, 'off' | 'aurora' | 'grid'>;

function readColor(name: string, fallback: string): string {
  try {
    const el = document.querySelector('.app') ?? document.documentElement;
    return getComputedStyle(el).getPropertyValue(name).trim() || fallback;
  } catch {
    return fallback;
  }
}

function CanvasBackdrop({ kind }: { kind: CanvasKind }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const still = prefersReducedMotion();
    const ink = readColor('--ink', '#f3ede0');
    const accent = readColor('--accent', '#f2994a');
    const gold = readColor('--gold', '#f0c14b');

    let w = 0;
    let h = 0;
    const resize = () => {
      const dpr = Math.min(1.5, window.devicePixelRatio || 1);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    // Seeded once; positions are fractions of the viewport so a resize keeps them.
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    const stars = Array.from({ length: 90 }, () => ({ x: Math.random(), y: Math.random(), r: rnd(0.4, 1.5), p: rnd(0, Math.PI * 2), s: rnd(0.4, 1.2) }));
    const orbs = Array.from({ length: 16 }, (_, i) => ({ x: Math.random(), y: Math.random(), r: rnd(30, 90), v: rnd(0.004, 0.012), c: i % 3 === 0 ? gold : i % 3 === 1 ? accent : ink }));

    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      if (kind === 'stars') {
        ctx.fillStyle = ink;
        for (const s of stars) {
          ctx.globalAlpha = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(t * 0.0012 * s.s + s.p));
          const x = ((s.x + t * 0.000004 * s.s) % 1) * w;
          ctx.beginPath();
          ctx.arc(x, s.y * h, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (kind === 'bokeh') {
        for (const o of orbs) {
          const y = (((o.y - t * 0.00001 * o.v * 100) % 1) + 1) % 1;
          const x = o.x * w + Math.sin(t * 0.0003 + o.r) * 20;
          const g = ctx.createRadialGradient(x, y * h, 0, x, y * h, o.r);
          g.addColorStop(0, o.c);
          g.addColorStop(1, 'transparent');
          ctx.globalAlpha = 0.16;
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(x, y * h, o.r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        const lines = [
          { c: accent, a: 0.22, amp: 26, k: 0.008, sp: 0.0005, y: 0.62 },
          { c: gold, a: 0.16, amp: 34, k: 0.006, sp: -0.0004, y: 0.7 },
          { c: ink, a: 0.1, amp: 20, k: 0.011, sp: 0.0007, y: 0.78 },
        ];
        ctx.lineWidth = 2;
        for (const l of lines) {
          ctx.globalAlpha = l.a;
          ctx.strokeStyle = l.c;
          ctx.beginPath();
          for (let x = 0; x <= w; x += 8) {
            const y = l.y * h + Math.sin(x * l.k + t * l.sp) * l.amp + Math.sin(x * l.k * 0.37 - t * l.sp * 0.6) * l.amp * 0.5;
            if (x === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    };

    if (still) {
      draw(0);
      const onResize = () => {
        resize();
        draw(0);
      };
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }

    let raf = 0;
    let last = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 1000 / 24) return;
      last = now;
      draw(now);
    };
    const start = () => {
      if (raf === 0) raf = requestAnimationFrame(frame);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibility);
    if (!document.hidden) start();
    return () => {
      stop();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [kind]);

  return (
    <div className="cosmetic-backdrop" aria-hidden="true" data-cosmetic-backdrop={kind}>
      <canvas ref={ref} className="cosmetic-backdrop__canvas" />
    </div>
  );
}
