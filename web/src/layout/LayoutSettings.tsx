/**
 * Settings → Layout: reorder or hide the cards on Practice home and on your
 * own profile. Saved to your account when signed in, on this device otherwise.
 */

import { useState } from 'react';
import { Chip, ChipRow, Sheet } from '../ui';
import { useAuth } from '../auth';
import LayoutEditor from './LayoutEditor';
import { HOME_CARDS, PROFILE_CARDS } from './cards';
import type { Surface } from './layout';

export default function LayoutSettings() {
  const auth = useAuth();
  const [surface, setSurface] = useState<Surface>('home');
  return (
    <Sheet title="Layout">
      <p className="tiny muted">
        Reorder or hide cards. Drag a handle, or focus it and press Up or Down.
        {auth.user ? ' Saved to your account.' : ' Saved on this device; sign in to keep it across devices.'}
      </p>
      <ChipRow>
        <Chip label="Practice home" pressed={surface === 'home'} onToggle={() => setSurface('home')} />
        {auth.user ? (
          <Chip label="Your profile" pressed={surface === 'profile'} onToggle={() => setSurface('profile')} />
        ) : null}
      </ChipRow>
      {surface === 'profile' && auth.user ? (
        <LayoutEditor surface="profile" cards={PROFILE_CARDS} />
      ) : (
        <LayoutEditor surface="home" cards={HOME_CARDS} />
      )}
    </Sheet>
  );
}
