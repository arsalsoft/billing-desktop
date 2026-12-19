// The phone pass, kept up to date by itself in the app's own data folder
// (Windows: %APPDATA%\ArsalSoft Billing\phone-pass\<shopId>-phone-pass.json), readable by this
// Windows user only. Written as soon as Google Drive is connected and the shop's Drive folder
// and Sync sheet exist; written again only when what is in it would change (a new sign-in, a new
// folder, another shop code or name); deleted when Drive is disconnected. Never in Documents,
// Drive, GitHub or a log. ArsalSoft collects it from here to build the shop's phone app.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPhonePass, parsePhonePass, phonePassText, type PhonePass } from '../../shared/phone-pass';

export const PHONE_PASS_FOLDER = 'phone-pass';
const SUFFIX = '-phone-pass.json';
export const phonePassFileName = (shopId: string) => `${shopId}${SUFFIX}`;

/** What a pass is made from (see buildPhonePass). */
export interface PhonePassInputs {
  shopId: string | null;
  shopName: string;
  client: { clientId: string; clientSecret: string } | null;
  refreshToken: string | null;
  folderId: string | null;
  spreadsheetId: string | null;
}

export type PassUpdate = 'written' | 'unchanged' | 'removed' | 'none';

/** For Settings > Phones: whether the pass is there and when it was made. Never the pass itself. */
export interface PhonePassStatus {
  ready: boolean;
  madeAt: string | null;
}

/** The pass without the time it was made: two passes with the same key open the same thing. */
const keyOf = (p: PhonePass) => phonePassText({ ...p, madeAt: '' });

export class PhonePassKeeper {
  /** The key of the file on disk as last seen, so a sync round with nothing new reads no file. */
  private lastKey: string | null = null;

  constructor(
    private readonly o: {
      /** The folder: <userData>/phone-pass */
      dir: string;
      inputs: () => PhonePassInputs;
      now?: () => Date;
    },
  ) {}

  /** The pass as it would be made now (also for "Save a copy…"); an error text when it cannot be. */
  make(): ReturnType<typeof buildPhonePass> {
    return buildPhonePass({ ...this.o.inputs(), now: (this.o.now?.() ?? new Date()).toISOString() });
  }

  /** Brings the file in line with this computer: write, leave, or delete. */
  update(): PassUpdate {
    const made = this.make();
    if (!made.ok) {
      this.lastKey = null;
      return this.removeAll() ? 'removed' : 'none';
    }
    const key = keyOf(made.pass);
    const file = join(this.o.dir, phonePassFileName(made.pass.shopId));
    if (key === this.lastKey && existsSync(file)) return 'unchanged';
    const old = this.read(file);
    if (old && keyOf(old) === key) {
      this.lastKey = key;
      return 'unchanged';
    }
    mkdirSync(this.o.dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, phonePassText(made.pass), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
    this.removeAll(file); // another shop code's pass
    this.lastKey = key;
    return 'written';
  }

  status(): PhonePassStatus {
    const shopId = this.o.inputs().shopId;
    const pass = shopId ? this.read(join(this.o.dir, phonePassFileName(shopId))) : null;
    return { ready: !!pass, madeAt: pass?.madeAt || null };
  }

  private read(file: string): PhonePass | null {
    try {
      const r = parsePhonePass(readFileSync(file, 'utf8'));
      return r.ok ? r.pass : null;
    } catch {
      return null;
    }
  }

  /** Deletes the pass files here (all but `keep`); true when there was one. */
  private removeAll(keep?: string): boolean {
    let removed = false;
    let names: string[] = [];
    try {
      names = readdirSync(this.o.dir);
    } catch {
      return false;
    }
    for (const n of names) {
      const path = join(this.o.dir, n);
      if (path === keep || !(n.endsWith(SUFFIX) || n.endsWith(`${SUFFIX}.tmp`))) continue;
      rmSync(path, { force: true });
      removed = true;
    }
    return removed;
  }
}
