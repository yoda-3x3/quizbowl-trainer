/**
 * Terms of Service, routed at #/terms. Like a profile (#/u/<id>), it overlays
 * whichever tab is open, so a live room survives a look at the terms.
 *
 * Written in plain English for a mostly high-school audience. Bump TOS_VERSION
 * in workers/room/terms.ts whenever the substance here changes; signed-in
 * users are then asked to accept again (see TermsGate).
 */

import { useEffect, useState, type ReactNode } from 'react';
import { Button, Sheet } from '../ui';
import { MIN_AGE, TOS_VERSION } from '../../workers/room/terms';

export const TERMS_HASH = '#/terms';

/** True when `hash` routes to the Terms page. */
export function isTermsHash(hash: string): boolean {
  return hash === TERMS_HASH || hash === `${TERMS_HASH}/`;
}

/** Leaves the Terms page without adding a history entry. */
export function closeTerms(): void {
  if (typeof window === 'undefined' || !isTermsHash(window.location.hash)) return;
  history.replaceState(null, '', window.location.pathname + window.location.search);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** Whether the Terms page is currently routed to. */
export function useTermsRoute(): boolean {
  const [open, setOpen] = useState<boolean>(() =>
    typeof window === 'undefined' ? false : isTermsHash(window.location.hash),
  );
  useEffect(() => {
    const on = () => setOpen(isTermsHash(window.location.hash));
    on();
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return open;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Sheet title={title}>
      <div className="stack">{children}</div>
    </Sheet>
  );
}

export interface TermsProps {
  onExit?(): void;
}

export default function Terms({ onExit }: TermsProps) {
  return (
    <>
      <header className="topbar">
        <h1 className="topbar__title">Terms of Service</h1>
        {onExit ? (
          <div className="topbar__right">
            <Button variant="ghost" small onClick={onExit}>
              Done
            </Button>
          </div>
        ) : null}
      </header>

      <div className="app__body terms">
        <Sheet>
          <p>
            These are the rules for using Quizbowl Trainer. We kept them short and in plain
            English. By making an account or using the app, you agree to them.
          </p>
          <p className="tiny muted">Last updated {TOS_VERSION}</p>
        </Sheet>

        <Section title="Who we are">
          <p>
            Quizbowl Trainer is a free practice app for quizbowl players. It is run by Vish, an
            individual, not a company. When these terms say "we" or "us," they mean Vish.
          </p>
        </Section>

        <Section title="Who can use it">
          <ul>
            <li>You must be at least {MIN_AGE} years old to make an account.</li>
            <li>
              If you are under 18, you need permission from a parent or guardian to use the app.
              Please show them these terms.
            </li>
            <li>One account per person. Don't share your account or make extra ones.</li>
          </ul>
        </Section>

        <Section title="Your account">
          <ul>
            <li>Pick a username that isn't offensive and doesn't pretend to be someone else.</li>
            <li>
              Keep your password secret. You are responsible for what happens on your account.
            </li>
            <li>Tell us through Contact & feedback if you think someone got into your account.</li>
            <li>
              We may suspend or close accounts that break these rules or put other people at
              risk.
            </li>
          </ul>
        </Section>

        <Section title="Chat and community rules">
          <p>Be respectful. Treat other players the way you would at a real tournament. Do not:</p>
          <ul>
            <li>harass, bully or threaten anyone;</li>
            <li>post hate speech or attack people for who they are;</li>
            <li>post sexual content of any kind;</li>
            <li>spam, flood chat or advertise;</li>
            <li>pretend to be another player, a moderator or anyone else;</li>
            <li>
              share personal information, yours or anyone else's, like a home address, phone
              number or school schedule;
            </li>
            <li>share answers while a question is live in a room or tournament.</li>
          </ul>
        </Section>

        <Section title="Moderation and privacy of messages">
          <p>
            Moderators may review messages, including direct messages, to keep the community
            safe. Chat is not private, so don't send anything you wouldn't want a moderator to
            read.
          </p>
          <ul>
            <li>You can report a message or a player. Reports go to the moderators.</li>
            <li>
              Some words are filtered automatically, and links open with a warning before you
              leave the site.
            </li>
            <li>
              Moderators can delete messages, mute players for a while, or ban accounts. Serious
              or repeated problems lead to a ban.
            </li>
          </ul>
        </Section>

        <Section title="Questions and content">
          <ul>
            <li>
              Practice questions come from quizbowl packets and their original writers. They are
              here to help you study.
            </li>
            <li>
              If you import a packet, only import material you have the right to use. Don't upload
              anything illegal or harmful.
            </li>
            <li>
              Questions can have mistakes. If you find one, tell us through Contact & feedback.
            </li>
          </ul>
        </Section>

        <Section title="What we collect">
          <p>We keep only what the app needs to work:</p>
          <ul>
            <li>your username;</li>
            <li>your password, stored as a scrambled hash, never as the password itself;</li>
            <li>your birth year, to check you are old enough;</li>
            <li>your gameplay stats, like scores, buzzes and ratings;</li>
            <li>chat messages you send.</li>
          </ul>
          <p>
            We never sell your information. To ask for your account and data to be deleted, send
            a request through Contact & feedback.
          </p>
        </Section>

        <Section title="Ratings and leaderboards">
          <ul>
            <li>
              Your username, rank, rating and stats can be shown to other players on your profile
              and on leaderboards.
            </li>
            <li>
              Ratings are just for fun and practice. We may adjust or reset them, for example to
              fix a bug or undo cheating.
            </li>
            <li>Cheating, or using extra accounts to boost a rating, can get you banned.</li>
          </ul>
        </Section>

        <Section title="No warranty">
          <p>
            Quizbowl Trainer is a free project, offered "as is." It may have bugs, go down, lose
            data or change without warning. We don't promise it will always work or always be
            available.
          </p>
          <p>
            As far as the law allows, we are not responsible for any loss or harm that comes from
            using the app.
          </p>
        </Section>

        <Section title="Changes to these terms">
          <p>
            We may update these terms. When something important changes, we'll show you the new
            version in the app and ask you to agree again. The date at the top always shows the
            latest version.
          </p>
        </Section>

        <Section title="Contact">
          <p>
            Questions, safety concerns, or deletion requests? Use the in-app{' '}
            <a href="#/contact">Contact & feedback</a> form. It's the only way to reach us.
          </p>
        </Section>
      </div>
    </>
  );
}
