// The app's folders and spreadsheets in the owner's Drive. Every id is kept locally, so
// nothing is ever searched for by name (drive.file sees only files this app made).
//
//   BillNest - <shop>/  ("ArsalSoft Billing - <shop>" when made by the first versions; found by its id)
//     _sync/Sync                 tabs: changes, devices
//     2026/12 December/18/<shop> 2026-12-18   tabs: Sales, Payments, Items, Parties, Other
import type { GoogleApi } from './google-api';
import { DAY_HEADERS, DAY_TABS, monthFolderName } from './daysheet';
import { CHANGES_HEADER, DEVICES_HEADER } from './rows';
import type { SyncStore } from './sync-store';

export const ROOT_PREFIX = 'BillNest - ';

export class DriveLayout {
  constructor(
    private readonly api: GoogleApi,
    private readonly store: SyncStore,
    private readonly shopName: () => string,
  ) {}

  private async once(key: string, make: () => Promise<string>): Promise<string> {
    const known = this.store.fileId(key);
    if (known) return known;
    const id = await make();
    this.store.setFileId(key, id);
    return id;
  }

  /** A spreadsheet with these tabs and a header row on each. */
  private async spreadsheet(name: string, parent: string, tabs: string[], headers: Record<string, string[]>): Promise<string> {
    const id = await this.api.createSpreadsheetFile(name, parent);
    await this.api.setTabs(id, tabs);
    await this.api.writeRanges(id, tabs.map((t) => ({ range: `${t}!A1`, values: [headers[t]] })));
    return id;
  }

  root(): Promise<string> {
    return this.once('root', () => this.api.createFolder(`${ROOT_PREFIX}${this.shopName() || 'Shop'}`, null));
  }

  async syncSheet(): Promise<string> {
    const root = await this.root();
    const folder = await this.once('sync_folder', () => this.api.createFolder('_sync', root));
    return this.once('sync_sheet', () =>
      this.spreadsheet('Sync', folder, ['changes', 'devices'], { changes: CHANGES_HEADER, devices: DEVICES_HEADER }),
    );
  }

  /** Year, month and day folders and the day's spreadsheet, made the first time they are needed. */
  async daySheet(date: string): Promise<string> {
    const [y, m] = date.split('-');
    const root = await this.root();
    const year = await this.once(`year:${y}`, () => this.api.createFolder(y, root));
    const month = await this.once(`month:${y}-${m}`, () => this.api.createFolder(monthFolderName(Number(m)), year));
    const day = await this.once(`day:${date}`, () => this.api.createFolder(date.slice(8, 10), month));
    return this.once(`daysheet:${date}`, () =>
      this.spreadsheet(`${this.shopName() || 'Shop'} ${date}`, day, [...DAY_TABS], DAY_HEADERS),
    );
  }

  rootId(): string | null {
    return this.store.fileId('root');
  }
}
