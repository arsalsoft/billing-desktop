// Keys used on the bill and payment forms. Screens, on-screen hints and tests use these.
// Combos are written as comboOf() in the renderer produces them: 'ctrl+s', 'alt+d', 'ctrl+enter'.

export const FORM_KEYS = {
  save: 'ctrl+s',
  saveAndNew: 'ctrl+enter',
  print: 'ctrl+p',
  pdf: 'alt+f',
  share: 'alt+w',
  delete: 'alt+d',
  restore: 'ctrl+r',
} as const;

/** How a combo is shown on screen: 'ctrl+enter' -> 'Ctrl+Enter'. */
export function keyLabel(combo: string): string {
  return combo
    .split('+')
    .map((p) => (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))
    .join('+');
}
