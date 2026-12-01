/** Server-render smoke tests for achievements and the own-profile trackers. */

import { afterEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import AchievementsSheet, { AchievementGrid } from '../components/Achievements';
import { BuzzTrackerSheet, GapFinderSheet, NegCheckSheet } from '../components/ProfileTrackers';
import { ACHIEVEMENTS, PUBLIC_ACHIEVEMENTS } from '../../../workers/room/achievements';
import { DEFAULT_SETTINGS, normalizeSettings, updateSettings } from '../../ui';
import { __resetSettings } from '../../ui/useSettings';
import { ev } from './fixtures';

const clean = (html: string) => html.replace(/<!-- -->/g, '');

afterEach(() => __resetSettings());

describe('achievements on a profile', () => {
  const earned = [
    { id: 'heard-100', unlocked_at: 1_800_000_000_000 },
    { id: 'power-1', unlocked_at: 1_800_000_000_000 },
    { id: 'win-1', unlocked_at: 1_800_000_000_000 },
    { id: 'retired-id', unlocked_at: 1 },
  ];

  it('a public profile lists only the earned match-result achievements', () => {
    const html = clean(renderToString(createElement(AchievementsSheet, { earned, isMe: false })));
    expect(html).toContain('First win');
    // Practice-stat achievements are owner-only, even if a server sent them.
    expect(html).not.toContain('First hundred');
    expect(html).not.toContain('First power');
    expect(html).not.toContain('Ten wins');
    expect(html).toContain(`1 / ${PUBLIC_ACHIEVEMENTS.length}`);
  });

  it('your own profile counts against the whole catalogue', () => {
    const html = clean(renderToString(createElement(AchievementsSheet, { earned, isMe: true })));
    expect(html).toContain(`/ ${ACHIEVEMENTS.length}`);
  });

  it('an empty public profile says so', () => {
    expect(renderToString(createElement(AchievementsSheet, { earned: [], isMe: false }))).toContain('No achievements yet.');
  });

  it('draws icons by default and kanji when chosen', () => {
    const icons = renderToString(createElement(AchievementGrid, { earned, glyphs: 'icons' }));
    expect(icons).toContain('◔');
    expect(icons).not.toContain('百');
    const kanji = renderToString(createElement(AchievementGrid, { earned, glyphs: 'kanji' }));
    expect(kanji).toContain('百');
    expect(kanji).toContain('力');
  });

  it('your own grid shows locked ones with progress', () => {
    const stats = {
      heard: 150,
      correct: 0,
      powers: 1,
      categoriesPlayed: 0,
      categoriesStrong: 0,
      bestStreakDays: 0,
      ratedWins: 0,
      quickPlayWins: 0,
    };
    const html = clean(renderToString(createElement(AchievementGrid, { earned, glyphs: 'icons', stats })));
    expect(html).toContain('A thousand heard');
    expect(html).toContain('150 / 1,000');
  });

  it('the glyph setting persists through normalize', () => {
    expect(DEFAULT_SETTINGS.achievementGlyphs).toBe('icons');
    expect(normalizeSettings({ achievementGlyphs: 'kanji' }).achievementGlyphs).toBe('kanji');
    expect(normalizeSettings({ achievementGlyphs: 'emoji' }).achievementGlyphs).toBe('icons');
    updateSettings({ achievementGlyphs: 'kanji' });
    const html = renderToString(createElement(AchievementsSheet, { earned, isMe: false }));
    expect(html).toContain('勝');
  });
});

describe('own-profile trackers', () => {
  it('render empty states that explain how to get data', () => {
    expect(renderToString(createElement(NegCheckSheet, { events: [] }))).toContain('No tossups on this device yet');
    expect(renderToString(createElement(BuzzTrackerSheet, { events: [] }))).toContain('No correct buzzes');
    expect(renderToString(createElement(GapFinderSheet, { events: [], onPlay: () => {} }))).toContain('Loading packets');
  });

  it('render data and are marked private', () => {
    const events = [
      ev({ directive: 'reject', points: -5, buzzWordIndex: 3, givenAnswer: 'plath' }),
      ev({ directive: 'reject', points: -5, buzzWordIndex: 5, givenAnswer: 'Plath' }),
      ev({ at: Date.now() - 1000 }),
    ];
    const neg = clean(renderToString(createElement(NegCheckSheet, { events })));
    expect(neg).toContain('only you see this');
    expect(neg).toContain('“plath”');
    const buzz = renderToString(createElement(BuzzTrackerSheet, { events }));
    expect(buzz).toContain('Literature');
    expect(buzz).toContain('<svg');
  });
});
