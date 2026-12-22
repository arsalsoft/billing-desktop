// Privacy: one switch for the whole app that blurs names, items and amounts while a customer is
// looking at the screen. A line being typed in stays readable (styles.css, .privacy-on).
import { useSyncExternalStore } from 'react';
import { useKeys } from './keys';
import { Kbd } from './shortcut-labels';

const KEY = 'home.privacy';
const listeners = new Set<() => void>();
let on = (() => {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
})();

export function togglePrivacy(): void {
  on = !on;
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* only for this run */
  }
  listeners.forEach((f) => f());
}

export const usePrivacy = (): boolean =>
  useSyncExternalStore(
    (f) => {
      listeners.add(f);
      return () => listeners.delete(f);
    },
    () => on,
  );

/** The eye button in a screen's header (Ctrl+H). */
export function PrivacyButton() {
  const hidden = usePrivacy();
  useKeys({ 'ctrl+h': togglePrivacy });
  return (
    <button type="button" className={`btn privacy-btn ${hidden ? 'on' : ''}`} onClick={togglePrivacy} aria-pressed={hidden} title="Blur the screen while a customer is looking">
      <EyeIcon off={hidden} /> <span className="privacy-label">{hidden ? 'Show' : 'Privacy'}</span> <Kbd>Ctrl+H</Kbd>
    </button>
  );
}

function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {off && <line x1="3" y1="3" x2="21" y2="21" />}
    </svg>
  );
}
