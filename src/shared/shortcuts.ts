// Keys used on the bill and payment forms. Screens, on-screen hints and tests use these.
// Combos are written as comboOf() in the renderer produces them: 'ctrl+s', 'alt+delete', 'ctrl+enter'.
// One rule everywhere: Alt+Delete deletes; Alt+D opens the date range (only where there is one).

export const FORM_KEYS = {
  save: 'ctrl+s',
  saveAndNew: 'ctrl+enter',
  print: 'ctrl+p',
  pdf: 'alt+f',
  share: 'alt+w',
  delete: 'alt+delete',
  dateRange: 'alt+d',
  restore: 'ctrl+r',
  /** Sale form: Cash / Credit switch */
  cashCredit: 'alt+c',
  /** Sale form: new bill tab, close tab, next tab */
  newTab: 'ctrl+t',
  closeTab: 'ctrl+w',
  nextTab: 'ctrl+tab',
} as const;

/** How a combo is shown on screen: 'ctrl+enter' -> 'Ctrl+Enter'. */
export function keyLabel(combo: string): string {
  return combo
    .split('+')
    .map((p) => (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))
    .join('+');
}
