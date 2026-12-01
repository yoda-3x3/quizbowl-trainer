/**
 * The Research tools: their ids, Practice-home copy, and the tiny hand-off
 * that tells the Research screen which tool to open.
 *
 * App has a single 'research' practice view; which tool it shows is passed
 * through `openResearch()` rather than a new PracticeMode per tool, so the
 * shared App/Home files only learn about one new destination.
 */

export type ResearchToolId =
  | 'fact-sheet'
  | 'keywords'
  | 'buzzwords'
  | 'canon'
  | 'clusters'
  | 'pyramid'
  | 'quotations'
  | 'packet';

export interface ResearchTool {
  id: ResearchToolId;
  title: string;
  body: string;
}

export const RESEARCH_TOOLS: readonly ResearchTool[] = [
  {
    id: 'fact-sheet',
    title: 'Fact Sheet',
    body: 'The clues that keep coming up for an answer, how often, and whether they come early or late.',
  },
  {
    id: 'keywords',
    title: 'Keyword Frequency',
    body: 'Words most tied to an answer, or the answers a word usually points to.',
  },
  {
    id: 'buzzwords',
    title: 'Buzzwords',
    body: 'Giveaway phrases that almost always mean one answer, checked against the whole database.',
  },
  {
    id: 'canon',
    title: 'Canon Tracker',
    body: 'The most-asked answers in a category: which you convert, which you miss, which you have never heard.',
  },
  {
    id: 'clusters',
    title: 'Answer Clusters',
    body: 'Answers that share clues with one you know, and the clues that tell them apart.',
  },
  {
    id: 'pyramid',
    title: 'Pyramid Check',
    body: 'Paste a tossup you wrote. Each clue is looked up to check it runs hardest to easiest.',
  },
  {
    id: 'quotations',
    title: 'Quotations',
    body: 'Name the work or author from a passage quoted in a literature tossup.',
  },
  {
    id: 'packet',
    title: 'Packet Builder',
    body: 'A balanced packet by category, difficulty and year. Play it, hear it read, or download it.',
  },
];

export function toolById(id: ResearchToolId): ResearchTool {
  return RESEARCH_TOOLS.find((t) => t.id === id) ?? RESEARCH_TOOLS[0]!;
}

let pending: ResearchToolId = 'fact-sheet';

/** Remembers which tool the Research screen should open next. */
export function openResearch(id: ResearchToolId): void {
  pending = id;
}

/** The tool the Research screen should show. */
export function pendingResearch(): ResearchToolId {
  return pending;
}

export const ATTRIBUTION = 'Questions from QB Reader';
export const ATTRIBUTION_URL = 'https://www.qbreader.org/';
