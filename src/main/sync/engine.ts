// Backup and two-way sync with the owner's Google Drive.
//   push:      unsent outbox rows -> "changes" tab (<= 500 sheet rows per call), marked sent
//              only after Google confirms. change_id = outbox id: a retry never duplicates.
//   day sheets: each pushed change -> a readable row on the sheet for its own date. A desktop
//              also writes the phones' changes it reads (phones never write day sheets).
//   pull:      "changes" rows after the last one read; other devices' changes are applied.
// Offline: everything waits in the outbox and goes later. Nothing is lost.
import type { DataService } from '../../db/data-service';
import type { Db } from '../../db/open';
import { devicePrefix, setDevicePrefix } from '../../db/core';
import { SYNCED_TABLES, TABLES_BEFORE_PRICE_HISTORY } from '../../db/tables';
import { nowIso } from '../../db/time';
import type { BackupStatus } from '../../shared/ipc';
import { applyRemoteChanges, type ApplyResult } from './apply';
import { dayEntryFor, DAY_TABS, needsDaySheet, type DayEntry } from './daysheet';
import { GoogleError, type GoogleApi } from './google-api';
import type { DriveLayout } from './layout';
import { encodeChange, joinParts, parseRow, type Op, type OutboxRow, type RemoteChange } from './rows';
import type { SyncStore } from './sync-store';

export const PUSH_ROWS_PER_CALL = 500;
export const PULL_ROWS_PER_CALL = 1000;
export const PULL_EVERY_MS = 15_000;

/** The outbox's word for each change kind in the Sync sheet (day sheets read outbox rows). */
const OPERATION: Record<Op, string> = { create: 'insert', update: 'update', delete: 'delete' };

export type EngineState = 'idle' | 'syncing' | 'offline' | 'error' | 'signed-out';

export interface SyncEngineOptions {
  db: Db;
  ds: DataService;
  api: GoogleApi;
  store: SyncStore;
  layout: DriveLayout;
  /** This device's name in the "devices" tab (read each time, so a new name goes up on the next push). */
  deviceName?: string | (() => string);
  log?: (m: string) => void;
  /** Called whenever the status may have changed. */
  onStatus?: () => void;
  /**
   * 'phone': registers as a phone, takes its own bill series ("M1-", "M2-"… by the order phones
   * joined) and leaves the day sheets to the desktop. Default 'desktop'.
   */
  kind?: 'desktop' | 'phone';
  /** The synced tables this app version knows. Default SYNCED_TABLES (tests act as an older version). */
  knownTables?: readonly string[];
  /** Sync sheet rows read per call. Default PULL_ROWS_PER_CALL. */
  pullRowsPerCall?: number;
}

/** Where a first full pull stands (the phone shows it as a progress bar). */
export interface PullProgress {
  read: number;
  total: number;
}

export class SyncEngine {
  private state: EngineState = 'idle';
  private lastError: string | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private kickTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly log: (m: string) => void;
  lastApply: ApplyResult | null = null;
  /** Set while the shop's history is being read for the first time. */
  progress: PullProgress | null = null;
  /** Kind of each device in the "devices" tab ('desktop' / 'phone'), read when a new one shows up. */
  private kinds = new Map<string, string>();

  constructor(private readonly o: SyncEngineOptions) {
    this.log = o.log ?? (() => undefined);
  }

  private get db() {
    return this.o.db;
  }
  private get store() {
    return this.o.store;
  }
  private get device() {
    return this.o.ds.deviceId;
  }
  private get known(): readonly string[] {
    return this.o.knownTables ?? SYNCED_TABLES;
  }
  private get batch(): number {
    return this.o.pullRowsPerCall ?? PULL_ROWS_PER_CALL;
  }

  // -------------------------------------------------------------- schedule

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.syncOnce(), PULL_EVERY_MS);
    void this.syncOnce();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.kickTimer) clearTimeout(this.kickTimer);
    this.timer = null;
    this.kickTimer = null;
  }

  /** Resolves when the round under way (if any) is done. */
  async idle(): Promise<void> {
    await this.running;
  }

  /** Something changed (a save, back online, woke up): sync soon. */
  kick(delayMs = 1500): void {
    if (this.kickTimer) clearTimeout(this.kickTimer);
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null;
      void this.syncOnce();
    }, delayMs);
  }

  /** One full round: push, day sheets, pull. Calls made meanwhile run once more after. */
  syncOnce(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.round();
      } while (this.again && this.state === 'idle');
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async round(): Promise<void> {
    this.setState('syncing');
    try {
      await this.registerDevice();
      await this.push();
      if (this.kind === 'phone') this.skipDaySheets();
      else await this.writeDaySheets();
      const queued = this.store.getNumber('day_queue_added');
      await this.pull();
      if (this.kind === 'desktop' && this.store.getNumber('day_queue_added') !== queued) await this.writeDaySheets();
      this.lastError = null;
      this.setState('idle');
    } catch (err) {
      const kind = (err as GoogleError).kind ?? (err as { kind?: string }).kind;
      this.lastError = (err as Error).message;
      if (kind === 'offline') this.setState('offline');
      else if (kind === 'auth') {
        this.setState('signed-out');
        this.stop();
      } else {
        this.log(`Sync problem: ${this.lastError}`);
        this.setState('error');
      }
    }
  }

  private setState(s: EngineState) {
    this.state = s;
    this.o.onStatus?.();
  }

  // ------------------------------------------------------------------ push

  private unsent(limit: number): OutboxRow[] {
    return this.db
      .prepare(`SELECT id, table_name, row_id, operation, payload FROM sync_outbox WHERE sent_at IS NULL ORDER BY id LIMIT ?`)
      .all(limit) as OutboxRow[];
  }

  /** After a write that may or may not have reached Google: see which of ours are already there. */
  private async settleUncertain(sheet: string): Promise<void> {
    if (this.store.get('push_uncertain') !== '1') return;
    const from = Math.max(2, this.store.getNumber('remote_rows_known') + 1);
    const rows = await this.o.api.getValues(sheet, `changes!A${from}:B`);
    const mine = rows.filter((r) => r[1] === this.device).map((r) => Number(r[0])).filter(Number.isFinite);
    if (mine.length) {
      const mark = this.db.prepare(`UPDATE sync_outbox SET sent_at = ? WHERE id = ? AND sent_at IS NULL`);
      const at = nowIso();
      this.db.transaction(() => {
        for (const id of mine) mark.run(at, id);
      })();
      this.log(`${mine.length} changes were already in the log; not sent again.`);
    }
    this.store.set('remote_rows_known', from - 1 + rows.length);
    this.store.set('push_uncertain', '0');
  }

  async push(): Promise<number> {
    const sheet = await this.o.layout.syncSheet();
    await this.settleUncertain(sheet);
    let sent = 0;
    for (;;) {
      const batch = this.unsent(PUSH_ROWS_PER_CALL);
      if (batch.length === 0) break;
      // Rows for this call: whole changes only (all parts of a split change go together).
      const rows: string[][] = [];
      const ids: number[] = [];
      for (const o of batch) {
        const r = encodeChange(o, this.device);
        if (rows.length + r.length > PUSH_ROWS_PER_CALL && rows.length > 0) break;
        rows.push(...r);
        ids.push(o.id);
      }
      let res: { lastRow: number };
      try {
        res = await this.o.api.append(sheet, 'changes', rows);
      } catch (err) {
        if ((err as GoogleError).uncertain) this.store.set('push_uncertain', '1');
        this.db.prepare(`UPDATE sync_outbox SET attempts = attempts + 1, last_error = ? WHERE id IN (${ids.map(() => '?').join(',')})`).run((err as Error).message, ...ids);
        throw err;
      }
      const at = nowIso();
      this.db.prepare(`UPDATE sync_outbox SET sent_at = ?, last_error = NULL WHERE id IN (${ids.map(() => '?').join(',')})`).run(at, ...ids);
      if (res.lastRow) this.store.set('remote_rows_known', Math.max(res.lastRow, this.store.getNumber('remote_rows_known')));
      this.store.set('last_sent_at', at);
      sent += ids.length;
      this.o.onStatus?.();
    }
    if (sent > 0 || this.store.get('device_name_changed') === '1') {
      await this.touchDevice();
      this.store.set('device_name_changed', '0');
    }
    return sent;
  }

  // --------------------------------------------------------------- devices

  private get kind(): 'desktop' | 'phone' {
    return this.o.kind ?? 'desktop';
  }

  /** True once this device is in the "devices" tab (a phone: and has its bill series). */
  get registered(): boolean {
    return !!this.store.get('device_row') && (this.kind !== 'phone' || !!devicePrefix(this.db));
  }

  private async registerDevice(): Promise<void> {
    if (this.registered) return;
    const sheet = await this.o.layout.syncSheet();
    if (!this.store.get('device_row')) {
      const at = nowIso();
      const r = await this.o.api.append(sheet, 'devices', [[this.device, this.deviceName(), this.kind, this.billSeries(), at, at]]);
      this.store.set('device_first_seen', at);
      this.store.set('device_row', r.firstRow || 0);
    }
    if (this.kind === 'phone' && !devicePrefix(this.db)) {
      // The phones' own rows in the order they were added: the n-th phone gets "Mn-". Rows are
      // appended one at a time, so two phones joining together still get different places.
      const rows = await this.o.api.getValues(sheet, 'devices!A2:C');
      const phones = rows.filter((r) => r[2] === 'phone').map((r) => r[0]);
      const place = phones.indexOf(this.device);
      if (place < 0) throw new Error('This phone could not find itself in the devices list. Try again.');
      setDevicePrefix(this.db, `M${place + 1}-`);
      await this.touchDevice();
    }
  }

  /** The day sheets are written by the desktop; a phone just marks its sent changes as done. */
  private skipDaySheets(): void {
    this.db.prepare(`UPDATE sync_outbox SET day_sheet_at = ? WHERE sent_at IS NOT NULL AND day_sheet_at IS NULL`).run(nowIso());
  }

  private deviceName(): string {
    const n = this.o.deviceName;
    return (typeof n === 'function' ? n() : n) || this.store.get('device_name') || 'Shop laptop';
  }

  /** A new name: saved here, sent to the "devices" tab on the next push. */
  setDeviceName(name: string): void {
    this.store.set('device_name', name);
    this.store.set('device_name_changed', '1');
  }

  private billSeries(): string {
    const own = devicePrefix(this.db);
    if (own) return `${own}1+ (all bills)`;
    const rows = this.db
      .prepare(`SELECT txn_type, prefix, next_number FROM number_series WHERE owner_device_id = ? AND deleted_at IS NULL ORDER BY txn_type`)
      .all(this.device) as { txn_type: string; prefix: string; next_number: number }[];
    return rows.map((r) => `${r.txn_type}: ${r.prefix}${r.next_number}+`).join('; ');
  }

  private async touchDevice(): Promise<void> {
    const row = this.store.getNumber('device_row');
    if (!row) return;
    const sheet = await this.o.layout.syncSheet();
    await this.o.api.writeRanges(sheet, [
      { range: `devices!B${row}:F${row}`, values: [[this.deviceName(), this.kind, this.billSeries(), this.store.get('device_first_seen') ?? '', nowIso()]] },
    ]);
  }

  // ------------------------------------------------------------ day sheets

  /**
   * Readable rows for this device's sent changes and for the phones' changes read from the Sync
   * sheet (sync_day_queue), each on the sheet for its own date. Each is marked once written.
   */
  async writeDaySheets(): Promise<number> {
    const BATCH = 2000;
    let written = 0;
    for (;;) {
      const own = this.db
        .prepare(
          `SELECT id, table_name, row_id, operation, payload FROM sync_outbox
           WHERE sent_at IS NOT NULL AND day_sheet_at IS NULL ORDER BY id LIMIT ?`,
        )
        .all(BATCH) as OutboxRow[];
      const phones =
        own.length < BATCH
          ? (this.db
              .prepare(`SELECT id, table_name, row_id, operation, payload FROM sync_day_queue WHERE day_sheet_at IS NULL ORDER BY id LIMIT ?`)
              .all(BATCH - own.length) as OutboxRow[])
          : [];
      if (own.length === 0 && phones.length === 0) return written;
      type Ids = { own: number[]; phones: number[] };
      const byDate = new Map<string, { ids: Ids; entries: DayEntry[] }>();
      const skip: Ids = { own: [], phones: [] };
      const sort = (rows: OutboxRow[], from: keyof Ids) => {
        for (const o of rows) {
          const e = dayEntryFor(this.db, o);
          if (!e || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) {
            skip[from].push(o.id);
            continue;
          }
          const g = byDate.get(e.date) ?? { ids: { own: [], phones: [] }, entries: [] };
          g.ids[from].push(o.id);
          g.entries.push(e);
          byDate.set(e.date, g);
        }
      };
      sort(own, 'own');
      sort(phones, 'phones');
      const mark = (ids: Ids) => {
        const at = nowIso();
        const set = (table: string, list: number[]) => {
          if (list.length) this.db.prepare(`UPDATE ${table} SET day_sheet_at = ? WHERE id IN (${list.map(() => '?').join(',')})`).run(at, ...list);
        };
        set('sync_outbox', ids.own);
        set('sync_day_queue', ids.phones);
      };
      mark(skip);
      for (const [date, g] of [...byDate].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const sheet = await this.o.layout.daySheet(date);
        // Only this device writes its day sheets, so the row counts kept here are exact.
        const data: { range: string; values: (string | number)[][] }[] = [];
        const next: Record<string, number> = {};
        for (const tab of DAY_TABS) {
          const values = g.entries.filter((e) => e.tab === tab).map((e) => e.row);
          if (!values.length) continue;
          const used = this.store.getNumber(`dayrows:${date}:${tab}`) || 1; // row 1 = header
          data.push({ range: `${tab}!A${used + 1}`, values });
          next[tab] = used + values.length;
        }
        await this.o.api.writeRanges(sheet, data);
        for (const [tab, n] of Object.entries(next)) this.store.set(`dayrows:${date}:${tab}`, n);
        mark(g.ids);
        written += g.ids.own.length + g.ids.phones.length;
      }
      this.o.onStatus?.();
    }
  }

  /** Whether a device is one of the shop's phones (the "devices" tab is read again for a new one). */
  private async isPhone(sheet: string, deviceId: string): Promise<boolean> {
    if (!this.kinds.has(deviceId)) {
      const rows = await this.o.api.getValues(sheet, 'devices!A2:C');
      for (const r of rows) if (r[0]) this.kinds.set(r[0], r[2] ?? '');
      if (!this.kinds.has(deviceId)) this.kinds.set(deviceId, ''); // not listed (yet): not a phone
    }
    return this.kinds.get(deviceId) === 'phone';
  }

  /** On a desktop: keeps the phones' changes for its day sheets. A change already kept is ignored. */
  private async queueForDaySheets(sheet: string, changes: RemoteChange[]): Promise<void> {
    if (this.kind !== 'desktop') return;
    const keep: RemoteChange[] = [];
    for (const c of changes) if (needsDaySheet(c.table) && (await this.isPhone(sheet, c.deviceId))) keep.push(c);
    if (!keep.length) return;
    const add = this.db.prepare(
      `INSERT OR IGNORE INTO sync_day_queue (device_id, change_id, table_name, row_id, operation, payload, queued_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const at = nowIso();
    let added = 0;
    this.db.transaction(() => {
      for (const c of keep) added += add.run(c.deviceId, c.changeId, c.table, c.rowId, OPERATION[c.op], JSON.stringify(c.payload), at).changes;
    })();
    if (added) this.store.set('day_queue_added', this.store.getNumber('day_queue_added') + added);
  }

  /**
   * Once, on a desktop that read the Sync sheet before it kept the phones' changes for its day
   * sheets: reads the phones' changes already there again, from the first one, and keeps them.
   */
  private async catchUpPhoneDays(sheet: string): Promise<void> {
    if (this.kind !== 'desktop' || this.store.get('phone_days_from_start') === '1') return;
    const readUpTo = this.store.getNumber('last_read_row');
    if (readUpTo > 1) {
      const devices = await this.o.api.getValues(sheet, `changes!B2:B${readUpTo}`);
      const kinds = await this.o.api.getValues(sheet, 'devices!A2:C');
      for (const r of kinds) if (r[0]) this.kinds.set(r[0], r[2] ?? '');
      const first = devices.findIndex((r) => this.kinds.get(r[0]) === 'phone');
      if (first >= 0) {
        for (let from = first + 2; from <= readUpTo; from += PULL_ROWS_PER_CALL) {
          const to = Math.min(readUpTo, from + PULL_ROWS_PER_CALL - 1);
          await this.queueForDaySheets(sheet, this.readChanges(await this.o.api.getValues(sheet, `changes!A${from}:H${to}`)));
        }
      }
    }
    this.store.set('phone_days_from_start', '1');
  }

  /**
   * After an update that knows more synced tables: the rows of those tables already passed by
   * (skipped as unknown) are read again from the first Sync sheet row up to last_read_row, and
   * only those tables' changes are applied. last_read_row does not move and nothing goes to the
   * day sheets again. Stopped half way (offline), it runs again on the next pull; a change
   * applied twice does nothing. A device that has read nothing yet only keeps the list.
   */
  private async catchUpNewTables(sheet: string): Promise<void> {
    const saved = this.store.get('tables_read_with');
    let before: readonly string[] = TABLES_BEFORE_PRICE_HISTORY;
    if (saved) {
      try {
        before = JSON.parse(saved) as string[];
      } catch {
        /* unreadable: as before the list was kept */
      }
    }
    const fresh = this.known.filter((t) => !before.includes(t));
    const readUpTo = this.store.getNumber('last_read_row');
    if (fresh.length && readUpTo > 1) {
      const known = (t: string) => fresh.includes(t);
      let read = 0;
      for (let from = 2; from <= readUpTo; from += this.batch) {
        const to = Math.min(readUpTo, from + this.batch - 1);
        const rows = (await this.o.api.getValues(sheet, `changes!A${from}:H${to}`)).filter((r) => known(r[2] ?? ''));
        const changes = this.readChanges(rows);
        applyRemoteChanges(this.db, this.o.ds, changes, known);
        read += changes.length;
      }
      this.log(`Read again from the start for new tables: ${fresh.join(', ')}, ${read} rows`);
    }
    if (saved !== JSON.stringify(this.known)) this.store.set('tables_read_with', JSON.stringify(this.known));
  }

  /** Other devices' changes in these Sync sheet rows (split changes joined once all parts are read). */
  private readChanges(rows: string[][]): RemoteChange[] {
    const changes: RemoteChange[] = [];
    const savePart = this.db.prepare(
      `INSERT OR REPLACE INTO sync_parts (device_id, change_id, part_no, part_count, chunk) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const raw of rows) {
      const r = parseRow(raw);
      if (!r || r.deviceId === this.device) continue;
      let text: string | null = r.text;
      if (r.part) {
        savePart.run(r.deviceId, r.changeId, r.part.no, r.part.count, r.text);
        const parts = this.db
          .prepare(`SELECT part_no AS no, part_count AS count, chunk FROM sync_parts WHERE device_id = ? AND change_id = ?`)
          .all(r.deviceId, r.changeId) as { no: number; count: number; chunk: string }[];
        text = joinParts(parts);
        if (text === null) continue; // wait for the other parts
        this.db.prepare(`DELETE FROM sync_parts WHERE device_id = ? AND change_id = ?`).run(r.deviceId, r.changeId);
      }
      try {
        changes.push({ ...r, payload: JSON.parse(text) as Record<string, unknown> });
      } catch {
        this.log(`Change ${r.deviceId}/${r.changeId} could not be read; skipped.`);
      }
    }
    return changes;
  }

  // ------------------------------------------------------------------ pull

  async pull(): Promise<number> {
    const sheet = await this.o.layout.syncSheet();
    let applied = 0;
    await this.catchUpPhoneDays(sheet);
    await this.catchUpNewTables(sheet);
    if (this.kind === 'phone' && !this.store.get('last_read_at')) {
      // first open: count the rows once so the phone can show how far it is
      const ids = await this.o.api.getValues(sheet, 'changes!A2:A');
      this.progress = { read: 0, total: ids.length };
      this.o.onStatus?.();
    }
    for (;;) {
      const last = Math.max(1, this.store.getNumber('last_read_row'));
      const rows = await this.o.api.getValues(sheet, `changes!A${last + 1}:H${last + this.batch}`);
      if (rows.length === 0) break;
      const changes = this.readChanges(rows);
      const known = this.known;
      this.lastApply = applyRemoteChanges(this.db, this.o.ds, changes, (t) => known.includes(t));
      await this.queueForDaySheets(sheet, changes);
      applied += this.lastApply.applied;
      const read = last + rows.length;
      this.store.set('last_read_row', read);
      this.store.set('remote_rows_known', Math.max(read, this.store.getNumber('remote_rows_known')));
      if (this.progress) {
        this.progress = { read: read - 1, total: Math.max(this.progress.total, read - 1) };
        this.o.onStatus?.();
      }
      if (rows.length < this.batch) break;
    }
    this.progress = null;
    this.store.set('last_read_at', nowIso());
    return applied;
  }

  // ---------------------------------------------------------------- status

  status(base: Pick<BackupStatus, 'configured' | 'connected' | 'email'>): BackupStatus {
    const n = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return {
      ...base,
      state: this.state,
      lastError: this.lastError,
      lastSentAt: this.store.get('last_sent_at'),
      lastReadAt: this.store.get('last_read_at'),
      waiting: n(`SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NULL`),
      daySheetsWaiting:
        n(`SELECT COUNT(*) AS n FROM sync_outbox WHERE sent_at IS NOT NULL AND day_sheet_at IS NULL`) +
        n(`SELECT COUNT(*) AS n FROM sync_day_queue WHERE day_sheet_at IS NULL`),
      conflicts: n(`SELECT COUNT(*) AS n FROM sync_conflicts WHERE resolved_at IS NULL`),
      initialTotal: n(`SELECT COUNT(*) AS n FROM sync_outbox WHERE is_initial_load = 1`),
      initialSent: n(`SELECT COUNT(*) AS n FROM sync_outbox WHERE is_initial_load = 1 AND sent_at IS NOT NULL`),
      folderId: this.o.layout.rootId(),
    };
  }
}
