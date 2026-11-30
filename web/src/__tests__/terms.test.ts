/**
 * Terms of Service: the gate shows only to signed-in users on an older (or no)
 * accepted version, the Terms page renders, and signup asks for the new fields.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import TermsGate, { __resetTermsGate, isTermsGatePending } from '../TermsGate';
import Terms, { isTermsHash } from '../screens/Terms';
import SignUp, { birthYearHint } from '../screens/SignUp';
import { __resetAuth, __setAuth, hasAcceptedTerms } from '../auth';
import { TOS_VERSION } from '../../workers/room/terms';

beforeEach(() => {
  __resetAuth();
  __resetTermsGate();
});

const user = (tosVersion: string | null | undefined) => ({
  id: 7,
  username: 'reader',
  role: 'user' as const,
  tosVersion,
  tourDone: true,
});

describe('hasAcceptedTerms', () => {
  it('is true only for the current version', () => {
    expect(hasAcceptedTerms(user(TOS_VERSION))).toBe(true);
    expect(hasAcceptedTerms(user('2020-01-01'))).toBe(false);
    expect(hasAcceptedTerms(user(null))).toBe(false);
    expect(hasAcceptedTerms(user(undefined))).toBe(false);
    expect(hasAcceptedTerms(null)).toBe(false);
  });
});

describe('TermsGate', () => {
  it('stays hidden when signed out', () => {
    __setAuth({ user: null, loading: false });
    expect(renderToString(createElement(TermsGate))).toBe('');
  });

  it('stays hidden when the current version is accepted', () => {
    __setAuth({ user: user(TOS_VERSION), loading: false });
    expect(renderToString(createElement(TermsGate))).toBe('');
  });

  it('shows for an older accepted version', () => {
    __setAuth({ user: user('2025-01-01'), loading: false });
    const html = renderToString(createElement(TermsGate));
    expect(html).toContain('We&#x27;ve updated our Terms');
    expect(html).toContain('href="#/terms"');
    expect(html).toContain('I agree');
    expect(html).toContain('Not now');
  });

  it('shows for a legacy account that never accepted', () => {
    __setAuth({ user: user(null), loading: false });
    expect(renderToString(createElement(TermsGate))).toContain('data-testid="terms-gate"');
  });

  it('is pending only for a signed-in user who has not answered', () => {
    expect(isTermsGatePending(null, false)).toBe(false);
    expect(isTermsGatePending(user(TOS_VERSION), false)).toBe(false);
    expect(isTermsGatePending(user(null), false)).toBe(true);
    expect(isTermsGatePending(user('2025-01-01'), true)).toBe(false);
  });
});

describe('Terms page', () => {
  it('routes on #/terms only', () => {
    expect(isTermsHash('#/terms')).toBe(true);
    expect(isTermsHash('#/u/3')).toBe(false);
    expect(isTermsHash('')).toBe(false);
  });

  it('names the app and operator, the version, and the contact form', () => {
    const html = renderToString(createElement(Terms, { onExit: () => {} }));
    expect(html).toContain('Quizbowl Trainer');
    expect(html).toContain('Vish');
    expect(html).toContain(`Last updated <!-- -->${TOS_VERSION}`);
    expect(html).toContain('Moderators may review messages, including direct messages, to keep the community safe.');
    expect(html).toContain('href="#/contact"');
    expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
    expect(html).not.toMatch(/\bbots?\b|\bAI\b|computer opponent/i);
  });
});

describe('SignUp', () => {
  it('asks for a birth year and a Terms checkbox', () => {
    const html = renderToString(createElement(SignUp));
    expect(html).toContain('birth year');
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('href="#/terms"');
  });

  it('hints under-13 and invalid years inline', () => {
    const now = Date.UTC(2026, 10, 30);
    expect(birthYearHint('', now)).toBeNull();
    expect(birthYearHint('2013', now)).toBeNull();
    expect(birthYearHint('2014', now)).toBe('You must be at least 13 to make an account.');
    expect(birthYearHint('1850', now)).toBe('Enter a valid birth year.');
    expect(birthYearHint('99', now)).toBeNull();
    expect(birthYearHint('2027', now)).toBe('Enter a valid birth year.');
  });
});
