import { useEffect } from 'react';
import { Confirm, Toasts } from '../ui/kit';
import { Offline } from '../ui/Safe';
import { End } from './End';
import { Entry, Gate, Setup, Shutter } from './Entry';
import { Home } from './Home';
import { Shell } from './Shell';
import { boot, g } from './state';

export function Guest() {
  const phase = g((s) => s.phase);
  const code = g((s) => s.code);
  useEffect(() => void boot(), []);
  return (
    <div className="app">
      {phase === 'boot' && <Offline />}
      {phase === 'gate' && <Gate />}
      {phase === 'setup' && <Setup />}
      {phase === 'home' && <Home />}
      {phase === 'entry' && code && <Entry code={code} />}
      {phase === 'in' && <Shell />}
      {phase === 'ended' && <End />}
      <Shutter />
      <Confirm />
      <Toasts />
    </div>
  );
}
