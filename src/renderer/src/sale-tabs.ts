// Bills open at once on the sale screen ("Sale 1", "Sale 2", +). Kept outside the screen,
// so an unsaved bill survives going to another screen and back. Not saved to disk.

export interface SaleTab<F = unknown> {
  id: string;
  /** Shown as "Sale <no>" */
  no: number;
  /** The form as last seen; null = not started (a fresh bill) */
  form: F | null;
  dirty: boolean;
  /** Party name once picked, for the tab title */
  party: string;
}

export class SaleTabStore<F = unknown> {
  tabs: SaleTab<F>[] = [];
  active = '';
  private counter = 0;
  private listeners = new Set<() => void>();

  constructor(private makeId: () => string = () => Math.random().toString(36).slice(2)) {
    this.add();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private changed() {
    for (const fn of this.listeners) fn();
  }

  get current(): SaleTab<F> {
    return this.tabs.find((t) => t.id === this.active) ?? this.tabs[0];
  }

  /** A new empty bill tab, made active. */
  add(): SaleTab<F> {
    const tab: SaleTab<F> = { id: this.makeId(), no: ++this.counter, form: null, dirty: false, party: '' };
    this.tabs = [...this.tabs, tab];
    this.active = tab.id;
    this.changed();
    return tab;
  }

  activate(id: string) {
    if (this.tabs.some((t) => t.id === id) && this.active !== id) {
      this.active = id;
      this.changed();
    }
  }

  /** Next (or previous) tab, wrapping round. */
  cycle(step: 1 | -1) {
    const i = this.tabs.findIndex((t) => t.id === this.active);
    this.activate(this.tabs[(i + step + this.tabs.length) % this.tabs.length].id);
  }

  /** Remembers a tab's form (no re-render: the open form already shows it). */
  remember(id: string, form: F, dirty: boolean, party: string) {
    const t = this.tabs.find((x) => x.id === id);
    if (!t) return;
    const titleChanged = t.dirty !== dirty || t.party !== party;
    t.form = form;
    t.dirty = dirty;
    t.party = party;
    if (titleChanged) this.changed();
  }

  /**
   * Closes a tab (after saving, or when the user closes it). The last tab is never removed:
   * it starts over as a fresh bill. Numbering restarts at 1 when only that one is left.
   */
  close(id: string) {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    if (this.tabs.length === 1) {
      this.counter = 0;
      this.tabs = [];
      this.add();
      return;
    }
    this.tabs = this.tabs.filter((t) => t.id !== id);
    if (this.active === id) this.active = this.tabs[Math.max(0, i - 1)].id;
    this.changed();
  }

  /** Starts a tab over as a fresh bill (after "save and new"). */
  restart(id: string) {
    const t = this.tabs.find((x) => x.id === id);
    if (!t) return;
    t.form = null;
    t.dirty = false;
    t.party = '';
    this.changed();
  }

  /** Forgets every open bill (when the user logs out). */
  reset() {
    this.counter = 0;
    this.tabs = [];
    this.add();
  }

  anyDirty(): boolean {
    return this.tabs.some((t) => t.dirty);
  }
}

/** The sale screen's tabs for this run of the app. */
export const saleTabs = new SaleTabStore(() => crypto.randomUUID());
