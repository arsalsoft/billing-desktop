// What the updater is doing, and what the screen shows. Pure, so it can be tested.

export type UpdatePhase = 'disabled' | 'idle' | 'checking' | 'downloading' | 'ready';

export interface UpdateState {
  phase: UpdatePhase;
  currentVersion: string;
  availableVersion: string | null;
  progressPercent: number | null;
  lastCheckAt: string | null;
  /** Last problem (kept for Settings > About only; never a popup). */
  lastError: string | null;
  /** Notes of the downloaded version. */
  newNotes: string | null;
}

export type UpdateEvent =
  | { type: 'check-start'; at: string }
  | { type: 'not-available'; at: string }
  | { type: 'available'; version: string }
  | { type: 'progress'; percent: number }
  | { type: 'downloaded'; version: string; notes: string | null }
  | { type: 'error'; message: string }
  | { type: 'offline'; at: string };

export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

export function initialUpdateState(currentVersion: string, enabled: boolean): UpdateState {
  return {
    phase: enabled ? 'idle' : 'disabled',
    currentVersion,
    availableVersion: null,
    progressPercent: null,
    lastCheckAt: null,
    lastError: null,
    newNotes: null,
  };
}

export function updateReducer(s: UpdateState, e: UpdateEvent): UpdateState {
  if (s.phase === 'disabled') return s;
  switch (e.type) {
    case 'check-start':
      // A download that is ready stays ready.
      return s.phase === 'ready' || s.phase === 'downloading' ? { ...s, lastCheckAt: e.at } : { ...s, phase: 'checking', lastCheckAt: e.at, lastError: null };
    case 'not-available':
      return s.phase === 'ready' ? s : { ...s, phase: 'idle', lastCheckAt: e.at };
    case 'available':
      return s.phase === 'ready' && s.availableVersion === e.version ? s : { ...s, phase: 'downloading', availableVersion: e.version, progressPercent: 0 };
    case 'progress':
      return s.phase === 'downloading' ? { ...s, progressPercent: Math.max(0, Math.min(100, Math.round(e.percent))) } : s;
    case 'downloaded':
      return { ...s, phase: 'ready', availableVersion: e.version, progressPercent: 100, newNotes: e.notes };
    case 'error':
      // No popups: back to quiet, a ready update stays ready.
      return { ...s, phase: s.phase === 'ready' ? 'ready' : 'idle', lastError: e.message, progressPercent: s.phase === 'ready' ? 100 : null };
    case 'offline':
      return { ...s, lastCheckAt: s.lastCheckAt, lastError: 'No internet: no check made.' };
  }
}

/** The banner: only when an update is downloaded and waiting for a restart. */
export function updateBanner(s: UpdateState): { show: boolean; text: string } {
  if (s.phase !== 'ready') return { show: false, text: '' };
  return { show: true, text: `Update ready (version ${s.availableVersion}): restart to finish.` };
}

export function dueForCheck(lastCheckAt: string | null, now: Date, every = CHECK_EVERY_MS): boolean {
  if (!lastCheckAt) return true;
  return now.getTime() - Date.parse(lastCheckAt) >= every;
}

/** The section of CHANGELOG.md for a version ("## 0.1.0 ..." up to the next "## "). */
export function notesForVersion(changelog: string, version: string): string | null {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^##\\s+v?${version.replace(/\./g, '\\.')}(\\s|$)`).test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim() || null;
}
