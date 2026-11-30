import { describe, expect, it } from 'vitest';
import { INITIAL_TOUR, decideOnLoad, tourReducer, type TourState } from '../tourState';
import { TOUR_STEPS } from '../tourSteps';

const started = (count = 3): TourState => tourReducer(INITIAL_TOUR, { type: 'start', count });

describe('tourReducer', () => {
  it('starts at the first step', () => {
    expect(started()).toEqual({ open: true, index: 0, count: 3, finished: null });
  });

  it('moves forward and back, never before the first step', () => {
    let s = started();
    s = tourReducer(s, { type: 'back' });
    expect(s.index).toBe(0);
    s = tourReducer(s, { type: 'next' });
    s = tourReducer(s, { type: 'next' });
    expect(s.index).toBe(2);
    s = tourReducer(s, { type: 'back' });
    expect(s.index).toBe(1);
  });

  it('Next on the last step completes the tour', () => {
    let s = started(2);
    s = tourReducer(s, { type: 'next' });
    s = tourReducer(s, { type: 'next' });
    expect(s.open).toBe(false);
    expect(s.finished).toBe('done');
  });

  it('skip closes it as skipped', () => {
    const s = tourReducer(started(), { type: 'skip' });
    expect(s).toMatchObject({ open: false, finished: 'skipped' });
  });

  it('maps Esc and the arrow keys', () => {
    let s = started();
    s = tourReducer(s, { type: 'key', key: 'ArrowRight' });
    expect(s.index).toBe(1);
    s = tourReducer(s, { type: 'key', key: 'ArrowLeft' });
    expect(s.index).toBe(0);
    const same = tourReducer(s, { type: 'key', key: 'a' });
    expect(same).toBe(s);
    s = tourReducer(s, { type: 'key', key: 'Escape' });
    expect(s).toMatchObject({ open: false, finished: 'skipped' });
  });

  it('ignores actions while closed', () => {
    expect(tourReducer(INITIAL_TOUR, { type: 'next' })).toBe(INITIAL_TOUR);
    expect(tourReducer(INITIAL_TOUR, { type: 'key', key: 'Escape' })).toBe(INITIAL_TOUR);
  });

  it('a replay restarts from the first step and clears the outcome', () => {
    const done = tourReducer(tourReducer(started(1), { type: 'next' }), { type: 'start', count: 1 });
    expect(done).toEqual({ open: true, index: 0, count: 1, finished: null });
  });
});

describe('decideOnLoad', () => {
  const base = { loading: false, localDone: false, user: null, hash: '' };

  it('waits for auth', () => {
    expect(decideOnLoad({ ...base, loading: true })).toBe('wait');
  });

  it('starts for a new visitor, signed in or out', () => {
    expect(decideOnLoad(base)).toBe('start');
    expect(decideOnLoad({ ...base, user: {} })).toBe('start');
    expect(decideOnLoad({ ...base, user: { tourDone: false } })).toBe('start');
  });

  it('does not start when the account or device already finished it', () => {
    expect(decideOnLoad({ ...base, user: { tourDone: true } })).toBe('none');
    expect(decideOnLoad({ ...base, localDone: true })).toBe('none');
  });

  it('syncs a device-finished tour to an account that does not know', () => {
    expect(decideOnLoad({ ...base, localDone: true, user: {} })).toBe('sync');
    expect(decideOnLoad({ ...base, localDone: true, user: { tourDone: true } })).toBe('none');
  });

  it('does not start over a #/ route', () => {
    expect(decideOnLoad({ ...base, hash: '#/u/12' })).toBe('none');
    expect(decideOnLoad({ ...base, hash: '#/terms' })).toBe('none');
  });

  it('waits while the Terms gate is asking, then starts', () => {
    expect(decideOnLoad({ ...base, blocked: true })).toBe('wait');
    expect(decideOnLoad({ ...base, user: { tourDone: false }, blocked: true })).toBe('wait');
    expect(decideOnLoad({ ...base, blocked: false })).toBe('start');
  });

  it('does not let the Terms gate hold up a tour that is already done', () => {
    expect(decideOnLoad({ ...base, user: { tourDone: true }, blocked: true })).toBe('none');
    expect(decideOnLoad({ ...base, localDone: true, user: {}, blocked: true })).toBe('sync');
  });
});

describe('TOUR_STEPS', () => {
  it('runs Welcome to Done in the specified order', () => {
    expect(TOUR_STEPS.map((s) => s.id)).toEqual([
      'welcome',
      'practice',
      'learn',
      'rooms',
      'chat',
      'quickplay',
      'tournaments',
      'ranks',
      'profile',
      'settings',
      'done',
    ]);
  });

  it('Quick Play is a centered card on the Tourneys tab', () => {
    const qp = TOUR_STEPS.find((s) => s.id === 'quickplay');
    expect(qp?.tab).toBe('tournaments');
    expect(qp?.targets).toBeUndefined();
  });

  it('the last step points to the replay', () => {
    expect(TOUR_STEPS[TOUR_STEPS.length - 1]?.body).toContain('Settings → Help & legal');
  });
});
