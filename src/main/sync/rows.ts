// Sync log rows: change_id | device_id | table | row_id | op | version | updated_at | payload_json
// A payload longer than 40,000 characters (a Sheets cell holds 50,000) is split into
// numbered parts with the same change_id; the reader joins them.

export const CHANGES_HEADER = ['change_id', 'device_id', 'table', 'row_id', 'op', 'version', 'updated_at', 'payload_json'];
export const DEVICES_HEADER = ['device_id', 'name', 'type', 'bill_series', 'first_seen', 'last_seen'];
export const MAX_CELL = 40_000;

export type Op = 'create' | 'update' | 'delete';
const OPS: Record<string, Op> = { insert: 'create', update: 'update', delete: 'delete' };

export interface OutboxRow {
  id: number;
  table_name: string;
  row_id: string;
  operation: string;
  payload: string;
}

export interface RemoteChange {
  changeId: string;
  deviceId: string;
  table: string;
  rowId: string;
  op: Op;
  version: number;
  updatedAt: string;
  payload: Record<string, unknown>;
}

const PART = /^@part (\d+)\/(\d+)@/;

/** Sheet rows for one outbox row (more than one when the payload is split). */
export function encodeChange(o: OutboxRow, deviceId: string): string[][] {
  const payload = JSON.parse(o.payload) as { version?: number; updated_at?: string };
  const base = [String(o.id), deviceId, o.table_name, o.row_id, OPS[o.operation] ?? o.operation, String(payload.version ?? ''), String(payload.updated_at ?? '')];
  if (o.payload.length <= MAX_CELL) return [[...base, o.payload]];
  const parts: string[] = [];
  for (let i = 0; i < o.payload.length; i += MAX_CELL) parts.push(o.payload.slice(i, i + MAX_CELL));
  return parts.map((chunk, i) => [...base, `@part ${i + 1}/${parts.length}@${chunk}`]);
}

export interface ParsedRow {
  changeId: string;
  deviceId: string;
  table: string;
  rowId: string;
  op: Op;
  version: number;
  updatedAt: string;
  text: string;
  part: { no: number; count: number } | null;
}

/** One sheet row; null for the header or a row that does not look like a change. */
export function parseRow(row: string[]): ParsedRow | null {
  const [changeId, deviceId, table, rowId, op, version, updatedAt, text] = row;
  if (!changeId || changeId === 'change_id' || !deviceId || !table || !rowId || !['create', 'update', 'delete'].includes(op)) return null;
  const m = PART.exec(text ?? '');
  return {
    changeId,
    deviceId,
    table,
    rowId,
    op: op as Op,
    version: Number(version) || 0,
    updatedAt: updatedAt ?? '',
    text: m ? (text ?? '').slice(m[0].length) : (text ?? ''),
    part: m ? { no: Number(m[1]), count: Number(m[2]) } : null,
  };
}

/** Joined payload of a complete set of parts, or null if a part is missing. */
export function joinParts(parts: { no: number; count: number; chunk: string }[]): string | null {
  if (parts.length === 0) return null;
  const count = parts[0].count;
  const byNo = new Map(parts.map((p) => [p.no, p.chunk]));
  if (byNo.size !== count) return null;
  let out = '';
  for (let i = 1; i <= count; i++) {
    const c = byNo.get(i);
    if (c === undefined) return null;
    out += c;
  }
  return out;
}
