// Settings > Phones (desktop, owner only). The pass is made by itself in the app's data folder
// (sync/phone-pass-file.ts); these requests only say whether it is ready, or save a copy where
// the owner picks. No request ever answers with the pass itself.
import { writeFileSync } from 'node:fs';
import { phonePassText, type PhonePass } from '../shared/phone-pass';
import { OWNER_ONLY_MESSAGE, type Session } from './permissions';
import type { PhonePassStatus } from './sync/phone-pass-file';

export interface PhonesDeps {
  /** The shop is open (activated and the data loaded); otherwise this message. */
  locked: () => string | null;
  session: () => Session | null;
  backup: () => { phonePass(): { ok: true; pass: PhonePass } | { ok: false; error: string }; phonePassStatus(): PhonePassStatus } | null;
  /** Where to save a copy (the save dialog); null = cancelled. */
  pickTarget: (fileName: string) => Promise<string | null>;
}

export type PassStatusReply = { ok: true; status: PhonePassStatus } | { ok: false; error: string };
export type SaveCopyReply = { ok: true; path: string } | { ok: false; error: string };

export function phonesHandlers(d: PhonesDeps) {
  const refuse = (): string | null => d.locked() ?? (d.session()?.role === 'salesman' ? OWNER_ONLY_MESSAGE : null);
  return {
    'phones:passStatus': async (): Promise<PassStatusReply> => {
      const no = refuse();
      const backup = d.backup();
      if (no || !backup) return { ok: false, error: no ?? '' };
      const s = backup.phonePassStatus();
      return { ok: true, status: { ready: s.ready, madeAt: s.madeAt } };
    },
    /** "Save a copy…": the save dialog, for the rare case the pass is needed by hand. error '' = cancelled. */
    'phones:makePass': async (): Promise<SaveCopyReply> => {
      const no = refuse();
      const backup = d.backup();
      if (no || !backup) return { ok: false, error: no ?? '' };
      const made = backup.phonePass();
      if (!made.ok) return made;
      const target = await d.pickTarget(`${made.pass.shopId}-phone-pass.json`);
      if (!target) return { ok: false, error: '' };
      writeFileSync(target, phonePassText(made.pass), { mode: 0o600 });
      return { ok: true, path: target };
    },
  };
}
