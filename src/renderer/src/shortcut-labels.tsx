// Key labels on screen ("Alt+S" badges and the key bar at the bottom). Off by default:
// the keys still work and each one is named in the tooltip of its button instead.
// Settings > General can show them again. Kept per computer (it is how this screen looks).
import { Children, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { CAN } from './platform';

const KEY = 'ui.showShortcuts';
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

let current = read();

export function showShortcutLabels(): boolean {
  return current;
}

export function setShowShortcutLabels(on: boolean): void {
  current = on;
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* not remembered: fine */
  }
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useShowShortcuts(): boolean {
  return useSyncExternalStore(subscribe, showShortcutLabels, showShortcutLabels);
}

/** The text of a key label: <Kbd>Alt+{n}</Kbd> -> "Alt+1". */
export const keysText = (children: ReactNode) =>
  Children.toArray(children)
    .map((c) => (typeof c === 'string' || typeof c === 'number' ? String(c) : ''))
    .join('');

/** Tooltip for the element a hidden label sat in: "New sale (Alt+S)", keeping any title it had. */
export function tooltipFor(text: string, own: string | undefined, keys: string): string {
  const label = (own || text).replace(/\s+/g, ' ').trim();
  return label ? `${label} (${keys})` : keys;
}

/**
 * A key label. Shown as a badge when the setting is on; otherwise nothing is drawn and the key
 * goes into the tooltip of the button (or tab, or menu item) it is in.
 */
export function Kbd({ children }: { children: ReactNode }) {
  const show = useShowShortcuts();
  const keys = keysText(children);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!CAN.keyHints) return; // no keyboard here (the phone): no label and no key in the tooltip
    const parent = ref.current?.parentElement;
    if (!parent) return;
    // remember the element's own title once, so the tooltip never grows on re-render
    if (parent.dataset.ownTitle === undefined) parent.dataset.ownTitle = parent.getAttribute('title') ?? '';
    parent.title = tooltipFor(parent.textContent ?? '', parent.dataset.ownTitle, keys);
  });
  if (!CAN.keyHints) return null;
  if (show) return <kbd>{children}</kbd>;
  return <span ref={ref} hidden />;
}
