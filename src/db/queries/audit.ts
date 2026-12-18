import type { Db } from '../open';

export interface AuditRow {
  id: string;
  at: string;
  userName: string;
  action: 'edit' | 'delete' | 'restore' | 'settings';
  table: string;
  rowId: string;
  summary: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

/** Changes, newest first. from / to are local dates (YYYY-MM-DD); times are stored in UTC. */
export function listAudit(db: Db, f: { from?: string | null; to?: string | null; limit?: number } = {}): { rows: AuditRow[]; count: number } {
  const where = `deleted_at IS NULL AND (@from IS NULL OR at >= @from) AND (@to IS NULL OR at <= @to)`;
  const params = {
    from: f.from ? new Date(`${f.from}T00:00:00`).toISOString() : null,
    to: f.to ? new Date(`${f.to}T23:59:59.999`).toISOString() : null,
    limit: f.limit ?? 1000,
  };
  const rows = (
    db
      .prepare(
        `SELECT id, at, user_name AS userName, action, table_name AS "table", row_id AS rowId, summary, before_json, after_json
         FROM audit_log WHERE ${where} ORDER BY at DESC, rowid DESC LIMIT @limit`,
      )
      .all(params) as (Omit<AuditRow, 'before' | 'after'> & { before_json: string | null; after_json: string | null })[]
  ).map(({ before_json, after_json, ...r }) => ({ ...r, before: before_json ? JSON.parse(before_json) : null, after: after_json ? JSON.parse(after_json) : null }));
  const count = (db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE ${where}`).get(params) as { n: number }).n;
  return { rows, count };
}
