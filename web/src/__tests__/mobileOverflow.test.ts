/**
 * Regression guard for horizontal overflow at phone width (390px).
 *
 * The tab slide-in (`qbt-slide-in-forward` in theme.css) starts the page
 * 36px to the right. Transforms count toward scrollable overflow, so without
 * a clip the document grew to ~426px on every forward tab switch, and on a
 * phone the layout viewport (and the fixed tab bar sized to it) stayed that
 * wide. jsdom has no layout, so this checks the CSS that prevents it.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = (file: string) => readFileSync(join(process.cwd(), 'src', file), 'utf8');

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(source: string, selector: string): string {
  const re = new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`);
  return re.exec(source)?.[2] ?? '';
}

describe('390px overflow guard', () => {
  it('the slide-in still moves the page sideways (so the clip is needed)', () => {
    expect(css('theme.css')).toMatch(/@keyframes qbt-slide-in-forward[\s\S]*?translateX\(\d+px\)/);
  });

  it('clips horizontal overflow on the app shell without making it a scroll container', () => {
    const app = rule(css('theme.css'), '.app');
    expect(app).toMatch(/overflow-x:\s*clip/);
    // `hidden` would make .app a scroll container and break the sticky topbar.
    expect(app).not.toMatch(/overflow(-x)?:\s*hidden/);
  });

  it('the Study tools grid lets its cards shrink below their content width', () => {
    const tools = css('learn/tools/tools.css');
    expect(rule(tools, '.lt-grid')).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
    expect(rule(tools, '.lt-grid .mode-card')).toMatch(/min-width:\s*0/);
  });
});
