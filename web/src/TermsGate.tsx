/**
 * Asks a signed-in user to accept the current Terms of Service when their
 * accepted version is older than TOS_VERSION (or missing).
 *
 * Shown at most once per app load: "Not now" hides it for the rest of the
 * session, and "I agree" records acceptance and refreshes the user. It stays
 * out of the way while the Terms page itself is open so the link can be read.
 */

import { useState, useSyncExternalStore } from 'react';
import { Button, Sheet } from './ui';
import { acceptTerms, hasAcceptedTerms, useAuth, type AuthUser } from './auth';
import { useTermsRoute } from './screens/Terms';

/** Session-only: set by "Not now" so the gate stays closed until reload. */
let dismissedThisLoad = false;
const dismissListeners = new Set<() => void>();

function setDismissedThisLoad(value: boolean): void {
  dismissedThisLoad = value;
  for (const l of dismissListeners) l();
}

function subscribeDismissed(listener: () => void): () => void {
  dismissListeners.add(listener);
  return () => {
    dismissListeners.delete(listener);
  };
}

const readDismissed = (): boolean => dismissedThisLoad;

/**
 * Re-opens the gate on demand (e.g. chat's "Review & accept" after a send was
 * refused with reason 'terms'). It still shows only while the signed-in user
 * has not accepted the current version.
 */
export function openTermsGate(): void {
  setDismissedThisLoad(false);
}

/** Test hook: forget a "Not now" from an earlier render. */
export function __resetTermsGate(): void {
  setDismissedThisLoad(false);
}

/**
 * True while the gate still wants an answer from this user (it has not been
 * accepted or put off with "Not now"). Other first-run UI, like the
 * walkthrough, waits on this so the two never stack. It stays true while the
 * Terms page is open, because the gate comes back when that page closes.
 */
export function isTermsGatePending(
  user: Pick<AuthUser, 'tosVersion'> | null | undefined,
  dismissed: boolean,
): boolean {
  return !!user && !hasAcceptedTerms(user) && !dismissed;
}

/** Hook form of `isTermsGatePending` for the signed-in user. */
export function useTermsGatePending(): boolean {
  const auth = useAuth();
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed, readDismissed);
  return isTermsGatePending(auth.user, dismissed);
}

export default function TermsGate() {
  const auth = useAuth();
  const onTermsPage = useTermsRoute();
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed, readDismissed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const user = auth.user;
  if (!user || hasAcceptedTerms(user) || dismissed || onTermsPage) return null;

  const notNow = () => {
    setDismissedThisLoad(true);
  };

  const agree = async () => {
    setBusy(true);
    setError(null);
    try {
      await acceptTerms();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="modal__scrim"
      role="presentation"
      data-testid="terms-gate"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.6)',
        zIndex: 100,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div role="dialog" aria-modal="true" aria-label="We've updated our Terms" style={{ maxWidth: 420, width: '100%' }}>
        <Sheet title="We've updated our Terms">
          <div className="stack">
            <ul>
              <li>Be respectful in chat. No harassment, hate, threats or spam.</li>
              <li>Never share personal info like your address, phone number or school schedule.</li>
              <li>Moderators may review messages, including direct messages, to keep everyone safe.</li>
              <li>You need to be 13 or older, with a parent or guardian's OK if you're under 18.</li>
            </ul>
            <p className="tiny">
              <a href="#/terms">Read the full Terms of Service</a>
            </p>
            {error ? <p className="banner banner--warn">{error}</p> : null}
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={notNow} disabled={busy}>
                Not now
              </Button>
              <Button onClick={() => void agree()} disabled={busy}>
                I agree
              </Button>
            </div>
          </div>
        </Sheet>
      </div>
    </div>
  );
}
