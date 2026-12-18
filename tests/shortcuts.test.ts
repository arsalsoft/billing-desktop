import { describe, expect, it } from 'vitest';
import { comboOf } from '../src/renderer/src/keys';
import { FORM_KEYS, keyLabel } from '../src/shared/shortcuts';

const ev = (key: string, code: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent;

describe('form shortcuts', () => {
  it('Ctrl+P prints, Ctrl+Enter saves and starts a new one', () => {
    expect(FORM_KEYS.print).toBe('ctrl+p');
    expect(FORM_KEYS.saveAndNew).toBe('ctrl+enter');
    expect(FORM_KEYS.save).toBe('ctrl+s');
    expect(FORM_KEYS.delete).toBe('alt+delete'); // one delete key on every screen
    expect(FORM_KEYS.dateRange).toBe('alt+d');
    expect(new Set(Object.values(FORM_KEYS)).size).toBe(Object.values(FORM_KEYS).length);
  });
  it('key events turn into those combos', () => {
    expect(comboOf(ev('p', 'KeyP', { ctrlKey: true }))).toBe(FORM_KEYS.print);
    expect(comboOf(ev('Enter', 'Enter', { ctrlKey: true }))).toBe(FORM_KEYS.saveAndNew);
    expect(comboOf(ev('π', 'KeyP', { altKey: true }))).toBe('alt+p'); // Alt+letter on any layout
    expect(comboOf(ev('Delete', 'Delete', { altKey: true }))).toBe(FORM_KEYS.delete);
  });
  it('labels for the screen', () => {
    expect(keyLabel(FORM_KEYS.saveAndNew)).toBe('Ctrl+Enter');
    expect(keyLabel(FORM_KEYS.print)).toBe('Ctrl+P');
  });
});
