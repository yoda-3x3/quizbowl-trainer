/**
 * The Research practice view: shows whichever tool `openResearch()` picked.
 * Each tool is its own screen with its own topbar; "Done" goes back to the
 * Practice home.
 */

import { useState } from 'react';
import { pendingResearch, type ResearchToolId } from './tools';
import FactSheetScreen from './screens/FactSheet';
import KeywordFrequencyScreen from './screens/KeywordFrequency';
import BuzzwordsScreen from './screens/Buzzwords';
import CanonTrackerScreen from './screens/CanonTracker';
import AnswerClustersScreen from './screens/AnswerClusters';
import PyramidCheckScreen from './screens/PyramidCheck';
import QuotationsScreen from './screens/Quotations';
import PacketBuilderScreen from './screens/PacketBuilder';

export interface ResearchHubProps {
  onExit(): void;
  /** Overrides the pending tool (tests). */
  tool?: ResearchToolId;
}

export default function ResearchHub({ onExit, tool }: ResearchHubProps) {
  const [id] = useState<ResearchToolId>(() => tool ?? pendingResearch());
  switch (id) {
    case 'keywords':
      return <KeywordFrequencyScreen onExit={onExit} />;
    case 'buzzwords':
      return <BuzzwordsScreen onExit={onExit} />;
    case 'canon':
      return <CanonTrackerScreen onExit={onExit} />;
    case 'clusters':
      return <AnswerClustersScreen onExit={onExit} />;
    case 'pyramid':
      return <PyramidCheckScreen onExit={onExit} />;
    case 'quotations':
      return <QuotationsScreen onExit={onExit} />;
    case 'packet':
      return <PacketBuilderScreen onExit={onExit} />;
    default:
      return <FactSheetScreen onExit={onExit} />;
  }
}
