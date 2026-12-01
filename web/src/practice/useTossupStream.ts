/**
 * The tossup feed for the clue-based modes: QB Reader under the player's
 * Settings filters, the bundled pack when offline, and the local cache as a
 * last resort. Same sources, same order as the Tossup screen.
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { TossupQueue } from '../data/qbreader';
import { cacheTossups, cachedTossups, pickUnseen } from '../data/cache';
import { filtersFrom, useSettings } from '../ui';
import type { Tossup } from '../types';

export function useTossupStream(): { next(): Promise<Tossup | null>; isOffline(): boolean } {
  const [settings] = useSettings();
  const filters = useMemo(() => filtersFrom(settings), [settings]);
  const queueRef = useRef<TossupQueue | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  if (queueRef.current === null) queueRef.current = new TossupQueue(filters);

  useEffect(() => {
    queueRef.current?.setFilters(filters);
  }, [filters]);

  const next = useCallback(async () => {
    let t = await queueRef.current!.next();
    if (!t) t = pickUnseen(await cachedTossups(), seenRef.current);
    if (!t) return null;
    seenRef.current.add(t.id);
    if (t.source === 'qbreader') void cacheTossups([t]);
    return t;
  }, []);

  const isOffline = useCallback(() => queueRef.current?.isOffline ?? false, []);

  return useMemo(() => ({ next, isOffline }), [next, isOffline]);
}
