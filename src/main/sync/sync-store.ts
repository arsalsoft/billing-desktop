// Local sync bookkeeping in the shop database (local-only tables from migration 003).
import type { Db } from '../../db/open';
import { nowIso } from '../../db/time';

export class SyncStore {
  constructor(private readonly db: Db) {}

  get(key: string): string | null {
    const r = this.db.prepare(`SELECT value FROM sync_state WHERE key = ?`).get(key) as { value: string | null } | undefined;
    return r?.value ?? null;
  }

  set(key: string, value: string | number | null): void {
    this.db
      .prepare(`INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(key, value === null ? null : String(value));
  }

  getNumber(key: string): number {
    const v = Number(this.get(key));
    return Number.isFinite(v) ? v : 0;
  }

  fileId(key: string): string | null {
    const r = this.db.prepare(`SELECT file_id FROM sync_files WHERE key = ?`).get(key) as { file_id: string } | undefined;
    return r?.file_id ?? null;
  }

  setFileId(key: string, fileId: string): void {
    this.db
      .prepare(`INSERT INTO sync_files (key, file_id, created_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET file_id = excluded.file_id`)
      .run(key, fileId, nowIso());
  }

  /** Forgets everything about the linked Drive (Disconnect). Shop data is not touched. */
  forgetDrive(): void {
    this.db.prepare(`DELETE FROM sync_files`).run();
    this.db.prepare(`DELETE FROM sync_state`).run();
    this.db.prepare(`DELETE FROM sync_parts`).run();
  }
}
