import { useEffect, useRef } from 'react';

/**
 * Keyboard shortcuts for a screen. Keys look like 'ctrl+s', 'alt+p', 'escape', 'f2'.
 * Letters use the physical key, so Alt+letter works on every keyboard layout.
 * Ignored while a dialog is open (the dialog handles its own keys).
 */
export function comboOf(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  let key = e.key.toLowerCase();
  if (e.code.startsWith('Key')) key = e.code.slice(3).toLowerCase();
  else if (e.code.startsWith('Digit')) key = e.code.slice(5);
  parts.push(key);
  return parts.join('+');
}

export const dialogOpen = () => document.querySelector('.modal-backdrop') !== null;

export function useKeys(map: Record<string, (e: KeyboardEvent) => void>, enabled = true): void {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (dialogOpen() || e.defaultPrevented) return;
      const fn = ref.current[comboOf(e)];
      if (fn) {
        e.preventDefault();
        fn(e);
      }
    };
    // On document: runs before the app-wide shortcuts, which listen on window.
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled]);
}
