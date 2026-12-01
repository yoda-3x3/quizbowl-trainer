/**
 * Settings → Cosmetics: backdrops, buzz effects and reading style. Every
 * option here is visual only; none changes how questions are read or judged.
 */

import { Chip, ChipRow, Sheet } from '../ui';
import { BACKDROPS, READ_FONTS, useCosmetics } from './store';

export default function CosmeticsSettings() {
  const [c, set] = useCosmetics();
  return (
    <Sheet title="Cosmetics">
      <p className="tiny muted">Backdrop: an animated layer over your theme. Light on battery, and still when your device asks for reduced motion.</p>
      <ChipRow>
        {BACKDROPS.map((b) => (
          <Chip key={b.id} label={b.label} pressed={c.backdrop === b.id} onToggle={() => set({ backdrop: b.id })} />
        ))}
      </ChipRow>

      <p className="tiny muted">Buzz effects: confetti on a power, a glow on a ten, a shake on a neg.</p>
      <ChipRow>
        <Chip label="Buzz effects" pressed={c.buzzEffects} onToggle={() => set({ buzzEffects: !c.buzzEffects })} />
      </ChipRow>

      <p className="tiny muted">Reading style: the question font, a highlight that follows the reading cursor, and a drop cap.</p>
      <ChipRow>
        {READ_FONTS.map((f) => (
          <Chip
            key={f.id}
            label={<span style={{ fontFamily: f.stack }}>{f.label}</span>}
            pressed={c.readFont === f.id}
            onToggle={() => set({ readFont: f.id })}
          />
        ))}
      </ChipRow>
      <ChipRow>
        <Chip label="Follow cursor" pressed={c.followCursor} onToggle={() => set({ followCursor: !c.followCursor })} />
        <Chip label="Drop cap" pressed={c.dropCap} onToggle={() => set({ dropCap: !c.dropCap })} />
      </ChipRow>
    </Sheet>
  );
}
