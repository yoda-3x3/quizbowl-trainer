/**
 * The cards each customizable surface has, in default order. Adding a card
 * here is all a new Practice mode or profile section needs to become
 * reorderable; saved layouts pick it up in its default slot (layout.ts).
 */

import type { CardDef } from './layout';

export const HOME_CARDS: readonly CardDef[] = [
  { id: 'tossup', label: 'Tossups' },
  { id: 'bonus', label: 'Bonuses' },
  { id: 'starred', label: 'Starred' },
  { id: 'rival', label: 'AI Rival' },
  { id: 'challenge', label: 'Challenge' },
  { id: 'ear', label: 'Ear training' },
  { id: 'vision', label: 'Vision trainer' },
  { id: 'oac', label: 'OAC match' },
  { id: 'lightning', label: 'Lightning' },
  { id: 'firstlines', label: 'First Lines' },
  { id: 'coach', label: 'Coach Mode' },
  { id: 'fastcalc', label: 'Fast Calculations' },
  { id: 'moderator', label: 'Moderator' },
  { id: 'import', label: 'Import a packet' },
  { id: 'research', label: 'Research' },
  { id: 'numbers', label: 'Your numbers' },
  { id: 'drilling', label: 'Drilling' },
];

export const PROFILE_CARDS: readonly CardDef[] = [
  { id: 'head', label: 'Name and rank' },
  { id: 'achievements', label: 'Achievements' },
  { id: 'categories', label: 'By category' },
  { id: 'trackers', label: 'Trackers' },
  { id: 'recent', label: 'Recent activity' },
];

export const HOME_IDS = HOME_CARDS.map((c) => c.id);
export const PROFILE_IDS = PROFILE_CARDS.map((c) => c.id);
