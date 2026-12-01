/**
 * The "Research" block on the Practice home: one card per tool, in the same
 * mode-card style as the practice modes above it.
 */

import { ATTRIBUTION, RESEARCH_TOOLS, openResearch, type ResearchToolId } from './tools';

export interface ResearchSectionProps {
  /** Opens the Research practice view. */
  onOpen(): void;
}

export default function ResearchSection({ onOpen }: ResearchSectionProps) {
  const open = (id: ResearchToolId) => {
    openResearch(id);
    onOpen();
  };
  return (
    <section className="stack" aria-labelledby="research-heading" data-testid="research-section">
      <div className="sheet__head">
        <h2 id="research-heading" className="sheet__title">
          Research
        </h2>
        <span className="tiny muted">{ATTRIBUTION}</span>
      </div>
      <div className="mode-grid">
        {RESEARCH_TOOLS.map((t) => (
          <button key={t.id} type="button" className="mode-card" onClick={() => open(t.id)}>
            <span className="mode-card__title">{t.title}</span>
            <span className="mode-card__body">{t.body}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
