/**
 * Client side of the Contact & feedback form.
 *
 * `#/contact` overlays whichever tab is open, the same way a profile route
 * does. `useContactRoute()` reports whether it is open; `closeContact()` goes
 * back in history when the page was opened from inside the app, and otherwise
 * (a direct link) just clears the hash.
 */

import { useEffect, useState } from 'react';

export type ContactKind = 'bug' | 'idea' | 'safety' | 'other';

export const CONTACT_KIND_OPTIONS: ReadonlyArray<{ id: ContactKind; label: string }> = [
  { id: 'bug', label: 'Bug' },
  { id: 'idea', label: 'Idea' },
  { id: 'safety', label: 'Safety concern' },
  { id: 'other', label: 'Other' },
];

export const CONTACT_BODY_MAX = 2000;
export const CONTACT_REPLY_TO_MAX = 200;

export const CONTACT_HASH = '#/contact';

export function isContactHash(hash: string): boolean {
  return hash === CONTACT_HASH || hash === `${CONTACT_HASH}/`;
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

export interface ContactPayload {
  kind: ContactKind;
  body: string;
  replyTo?: string;
}

/** POST /api/contact. Throws an Error carrying the server's message. */
export async function sendContact(payload: ContactPayload): Promise<void> {
  const res = await fetch('/api/contact', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.ok) return;
  let message = `request failed (${res.status})`;
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string' && body.error.length > 0) message = body.error;
  } catch {
    // Non-JSON body; keep the generic message.
  }
  throw new Error(message);
}

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

/** True once the app itself navigated to #/contact, so Back can use history. */
let enteredInApp = false;

export function openContact(): void {
  window.location.hash = CONTACT_HASH;
}

export function closeContact(): void {
  if (!isContactHash(window.location.hash)) return;
  if (enteredInApp) {
    enteredInApp = false;
    history.back();
    return;
  }
  // Opened from a direct link: drop the hash without adding a history entry.
  history.replaceState(null, '', window.location.pathname + window.location.search);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** Whether #/contact is the current route. */
export function useContactRoute(): boolean {
  const [open, setOpen] = useState<boolean>(() =>
    typeof window === 'undefined' ? false : isContactHash(window.location.hash),
  );
  useEffect(() => {
    const on = () => {
      const now = isContactHash(window.location.hash);
      if (now && !open) enteredInApp = true;
      if (!now) enteredInApp = false;
      setOpen(now);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, [open]);
  return open;
}
