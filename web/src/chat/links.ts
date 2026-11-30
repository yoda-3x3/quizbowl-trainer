/**
 * Chat message text -> safe segments.
 *
 * Messages render as TEXT ONLY. The one thing turned into a control is a
 * link, detected with the server's own LINK_RE / extractLinks so the client
 * and the filter agree on what a link is (including the trailing-punctuation
 * trim). A link never becomes a live <a href> straight away: it opens the
 * leaving-site confirm first, and only http(s) URLs survive normalization.
 */

import { LINK_RE, extractLinks } from '../../workers/room/chatFilter';

export type TextSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; url: string };

/**
 * Normalizes a detected link to an absolute http(s) URL, or null when it is
 * not one we are willing to open. Bare `www.` hosts become https://.
 */
export function safeUrl(link: string): string | null {
  const raw = link.trim();
  if (raw === '') return null;
  const withScheme = /^www\./i.test(raw) ? `https://${raw}` : raw;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  // No credentials in a link someone else typed.
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

/** Splits a message body into plain text and link segments, in order. */
export function splitLinks(body: string): TextSegment[] {
  const out: TextSegment[] = [];
  let pos = 0;
  const pushText = (text: string) => {
    if (text === '') return;
    const last = out[out.length - 1];
    if (last && last.kind === 'text') last.text += text;
    else out.push({ kind: 'text', text });
  };
  for (const m of body.matchAll(new RegExp(LINK_RE.source, LINK_RE.flags))) {
    const start = m.index ?? 0;
    // extractLinks on the match alone applies the shared trailing trim.
    const trimmed = extractLinks(m[0])[0];
    const url = trimmed ? safeUrl(trimmed) : null;
    if (!trimmed || !url) continue;
    pushText(body.slice(pos, start));
    out.push({ kind: 'link', text: trimmed, url });
    pos = start + trimmed.length;
  }
  pushText(body.slice(pos));
  return out;
}
