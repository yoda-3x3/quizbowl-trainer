/**
 * The first-run walkthrough's steps, in order.
 *
 * Each step may switch to a tab and may spotlight an element. `targets` is a
 * list of CSS selectors tried in order; the first one present on screen is
 * the spotlight. A step with no targets (or none found) shows a centered card
 * over a plain dim backdrop.
 *
 * The copy describes what the screens actually do; keep it in step with them.
 */

export type TourTab =
  | 'practice'
  | 'learn'
  | 'rooms'
  | 'chat'
  | 'tournaments'
  | 'leaderboard'
  | 'settings';

export interface TourStep {
  id: string;
  /** Tab to show for this step; omitted means stay on the current tab. */
  tab?: TourTab;
  targets?: readonly string[];
  title: string;
  body: string;
}

const tabTarget = (id: TourTab) => `[data-tour="tab-${id}"]`;

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to Quizbowl Trainer',
    body: 'A quick look around: where to practice, study, play other people and see your rank. It takes about a minute.',
  },
  {
    id: 'practice',
    tab: 'practice',
    targets: ['[data-tour="practice-start"]', tabTarget('practice')],
    title: 'Practice',
    body: 'Tossups are read word by word: Space buzzes, Enter submits, and early buzzes earn power. Bonuses, ear training, the vision trainer, OAC matches and packet import sit just below.',
  },
  {
    id: 'learn',
    tab: 'learn',
    targets: [tabTarget('learn')],
    title: 'Learn',
    body: 'One unit per category, each a path of five lessons, plus a daily streak and a review queue of questions you missed. It all builds from your practice history.',
  },
  {
    id: 'rooms',
    tab: 'rooms',
    targets: [tabTarget('rooms')],
    title: 'Rooms',
    body: 'Create a room and share its four-letter code, or type a friend’s code to join. Everyone hears the same question and races to buzz.',
  },
  {
    id: 'chat',
    tab: 'chat',
    targets: [tabTarget('chat')],
    title: 'Chat',
    body: 'Talk in the lobby, message friends, start group chats, and talk with your team in its team chat. You can chat inside rooms and matches too (chat pauses while a question is read). Tap ⋯ on any message to report or block someone.',
  },
  {
    id: 'quickplay',
    tab: 'tournaments',
    title: 'Quick Play',
    body: 'Signed in, the Quick Play button at the top of Tourneys finds you a head-to-head opponent in a game that counts toward your ELO, or sets up a private invite-code game that does not.',
  },
  {
    id: 'tournaments',
    tab: 'tournaments',
    targets: [tabTarget('tournaments')],
    title: 'Tournaments',
    body: 'Register for a tournament that is open, watch a running one live with standings, or look back at finished results. Anyone can watch; joining needs an account.',
  },
  {
    id: 'ranks',
    tab: 'leaderboard',
    targets: [tabTarget('leaderboard')],
    title: 'Ranks',
    body: 'Every player on one leaderboard, sorted by ELO and charted over the rank tiers. Once you have a rank, tap its badge at the top to jump here.',
  },
  {
    id: 'profile',
    title: 'Your profile',
    body: 'Your profile shows your rank, earned tags, accuracy by category and recent activity. Open yours from Settings once signed in, or tap any player’s name to see theirs.',
  },
  {
    id: 'settings',
    tab: 'settings',
    targets: [tabTarget('settings')],
    title: 'Settings',
    body: 'Set reading speed, the buzz clock, difficulty, categories, judge strictness and theme. You can sign in or make an account here too.',
  },
  {
    id: 'done',
    title: 'You’re all set',
    body: 'Replay any time from Settings → Help & legal.',
  },
];
