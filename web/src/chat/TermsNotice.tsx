/**
 * "Review & accept" for a composer whose send was refused (or whose gate is
 * closed) with reason 'terms'. If the client also sees the Terms as not yet
 * accepted, it re-opens the Terms gate (which links the full Terms and records
 * acceptance); ChatProvider refetches ChatMe when the accepted version
 * changes. If the client already thinks they are accepted (a stale session),
 * it records acceptance directly and refreshes ChatMe.
 */

import { useState } from 'react';
import { acceptTerms, hasAcceptedTerms, useAuth } from '../auth';
import { openTermsGate } from '../TermsGate';
import { useChat } from './ChatProvider';

export default function TermsAcceptButton() {
  const auth = useAuth();
  const chat = useChat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const review = async () => {
    if (!hasAcceptedTerms(auth.user)) {
      openTermsGate();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await acceptTerms();
      await chat?.refreshMe();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {' '}
      <button type="button" className="chat-textbtn" disabled={busy} onClick={() => void review()}>
        Review &amp; accept
      </button>
      {error ? <span className="chat-composer__error"> {error}</span> : null}
    </>
  );
}
