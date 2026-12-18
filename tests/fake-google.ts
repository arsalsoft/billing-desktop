// A small local stand-in for Google OAuth, Drive v3 and Sheets v4: only the calls the app
// makes. Used by tests and by scripts for screenshots. Never talks to real Google.
import ExcelJS from 'exceljs';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

type Cell = string | number | null;
export type Fault = '401' | '429' | '403rate' | '500' | 'drop' | 'drop-after';

interface Spreadsheet {
  tabs: Map<string, Cell[][]>;
  order: string[];
}

export interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
}

const colIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
const colLetter = (i: number) => {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

/** "changes!A12:H511", "Sales!A5", "changes!A2:B" */
function parseRange(range: string) {
  const [tab, cells = 'A1'] = range.split('!');
  const m = /^([A-Z]+)(\d+)?(?::([A-Z]+)(\d+)?)?$/.exec(cells)!;
  return {
    tab: tab.replace(/^'|'$/g, ''),
    c1: colIndex(m[1]),
    r1: m[2] ? Number(m[2]) : 1,
    c2: m[3] ? colIndex(m[3]) : m[2] && !m[3] ? Infinity : Infinity,
    r2: m[4] ? Number(m[4]) : m[3] || !m[2] ? Infinity : Infinity,
  };
}

export class FakeGoogle {
  server!: Server;
  base = '';
  files = new Map<string, FakeFile>();
  sheets = new Map<string, Spreadsheet>();
  email = 'owner@example.test';
  /** Every request: "METHOD path" */
  requests: string[] = [];
  faults: { match: (method: string, path: string) => boolean; fault: Fault }[] = [];
  delayMs = 0;
  /** While true every request fails as if the network were down. */
  down = false;
  private access = new Set<string>();
  private refresh = new Set<string>();
  private codes = new Map<string, { challenge: string; redirect: string }>();

  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  stop(): Promise<void> {
    return new Promise((r) => {
      this.server.closeAllConnections?.();
      this.server.close(() => r());
    });
  }

  /** The next request matching gets this fault (once). */
  fail(fault: Fault, match: (method: string, path: string) => boolean = () => true): void {
    this.faults.push({ match, fault });
  }

  /** Makes every access token invalid (the next call gets 401). */
  expireAccessTokens(): void {
    this.access.clear();
  }

  /** A refresh token as if the user had signed in. */
  issueRefreshToken(): string {
    const t = `refresh-${randomUUID()}`;
    this.refresh.add(t);
    return t;
  }

  /** As if someone deleted the file in Drive. */
  deleteFile(id: string): void {
    this.files.delete(id);
  }

  revokeRefreshTokens(): void {
    this.refresh.clear();
  }

  tab(spreadsheetId: string, tab: string): Cell[][] {
    return this.sheets.get(spreadsheetId)?.tabs.get(tab) ?? [];
  }

  findFiles(name: string | RegExp): FakeFile[] {
    return [...this.files.values()].filter((f) => (typeof name === 'string' ? f.name === name : name.test(f.name)));
  }

  count(prefix: string): number {
    return this.requests.filter((r) => r.startsWith(prefix)).length;
  }

  // ------------------------------------------------------------------ http

  private body(req: IncomingMessage): Promise<string> {
    return new Promise((r) => {
      let s = '';
      req.on('data', (c) => (s += c));
      req.on('end', () => r(s));
    });
  }

  private json(res: ServerResponse, status: number, data: unknown) {
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.base);
    const path = url.pathname;
    const method = req.method ?? 'GET';
    const text = await this.body(req);
    this.requests.push(`${method} ${path}`);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));

    if (this.down) {
      req.socket.destroy();
      return;
    }
    const i = this.faults.findIndex((f) => f.match(method, path));
    const fault = i >= 0 ? this.faults.splice(i, 1)[0].fault : null;
    if (fault === 'drop') {
      req.socket.destroy();
      return;
    }
    if (fault === '401') return this.json(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
    if (fault === '429') return this.json(res, 429, { error: { code: 429, message: 'Too many requests' } });
    if (fault === '403rate') return this.json(res, 403, { error: { code: 403, message: 'Rate Limit Exceeded', errors: [{ reason: 'rateLimitExceeded' }] } });
    if (fault === '500') return this.json(res, 500, { error: { code: 500, message: 'Backend Error' } });

    // --------------------------------------------------------- OAuth
    if (path === '/o/oauth2/v2/auth') {
      const q = url.searchParams;
      if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('scope')?.includes('drive.file')) {
        return this.json(res, 400, { error: 'invalid_request' });
      }
      const code = `code-${randomUUID()}`;
      this.codes.set(code, { challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')! });
      res.writeHead(302, { Location: `${q.get('redirect_uri')}/?code=${code}&state=${encodeURIComponent(q.get('state') ?? '')}` }).end();
      return;
    }
    if (path === '/token') {
      const f = new URLSearchParams(text);
      if (f.get('grant_type') === 'authorization_code') {
        const c = this.codes.get(f.get('code') ?? '');
        const verifier = f.get('code_verifier') ?? '';
        const ok = c && createHash('sha256').update(verifier).digest('base64url') === c.challenge && c.redirect === f.get('redirect_uri');
        if (!ok) return this.json(res, 400, { error: 'invalid_grant' });
        this.codes.delete(f.get('code')!);
        const refresh = this.issueRefreshToken();
        const access = this.newAccess();
        const idToken = ['e30', Buffer.from(JSON.stringify({ email: this.email })).toString('base64url'), 'sig'].join('.');
        return this.json(res, 200, { access_token: access, expires_in: 3600, refresh_token: refresh, id_token: idToken });
      }
      if (f.get('grant_type') === 'refresh_token') {
        if (!this.refresh.has(f.get('refresh_token') ?? '')) return this.json(res, 400, { error: 'invalid_grant' });
        return this.json(res, 200, { access_token: this.newAccess(), expires_in: 3600 });
      }
      return this.json(res, 400, { error: 'unsupported_grant_type' });
    }

    // ------------------------------------------------- everything else needs a token
    const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!this.access.has(token)) return this.json(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });

    const done = (status: number, data: unknown) => {
      if (fault === 'drop-after') {
        req.socket.destroy(); // the work was done, the answer is lost
        return;
      }
      this.json(res, status, data);
    };

    if (method === 'POST' && path === '/drive/v3/files') {
      const meta = JSON.parse(text) as { name: string; mimeType: string; parents?: string[] };
      const id = `f${this.files.size + 1}-${randomUUID().slice(0, 8)}`;
      this.files.set(id, { id, name: meta.name, mimeType: meta.mimeType, parents: meta.parents ?? [] });
      if (meta.mimeType === 'application/vnd.google-apps.spreadsheet') {
        this.sheets.set(id, { tabs: new Map([['Sheet1', []]]), order: ['Sheet1'] });
      }
      return done(200, { id });
    }

    const ex = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(path);
    if (ex && method === 'GET') {
      const s = this.sheets.get(decodeURIComponent(ex[1]));
      if (!s || !this.files.has(decodeURIComponent(ex[1]))) return this.json(res, 404, { error: { code: 404, message: 'File not found' } });
      const wb = new ExcelJS.Workbook();
      for (const t of s.order) {
        const ws = wb.addWorksheet(t);
        for (const row of s.tabs.get(t) ?? []) ws.addRow(row);
      }
      const buf = Buffer.from(await wb.xlsx.writeBuffer());
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }).end(buf);
      return;
    }

    let m = /^\/v4\/spreadsheets\/([^/:]+):batchUpdate$/.exec(path);
    if (m && method === 'POST') {
      const s = this.sheets.get(decodeURIComponent(m[1]));
      if (!s) return this.json(res, 404, { error: { code: 404 } });
      for (const r of (JSON.parse(text) as { requests: any[] }).requests) {
        if (r.updateSheetProperties) {
          const old = s.order[r.updateSheetProperties.properties.sheetId];
          const rows = s.tabs.get(old)!;
          s.tabs.delete(old);
          s.tabs.set(r.updateSheetProperties.properties.title, rows);
          s.order[r.updateSheetProperties.properties.sheetId] = r.updateSheetProperties.properties.title;
        }
        if (r.addSheet) {
          s.tabs.set(r.addSheet.properties.title, []);
          s.order.push(r.addSheet.properties.title);
        }
      }
      return done(200, { replies: [] });
    }

    m = /^\/v4\/spreadsheets\/([^/:]+)\/values:batchUpdate$/.exec(path);
    if (m && method === 'POST') {
      const s = this.sheets.get(decodeURIComponent(m[1]));
      if (!s) return this.json(res, 404, { error: { code: 404 } });
      for (const d of (JSON.parse(text) as { data: { range: string; values: Cell[][] }[] }).data) {
        const r = parseRange(d.range);
        const rows = s.tabs.get(r.tab);
        if (!rows) return this.json(res, 400, { error: { code: 400, message: `no tab ${r.tab}` } });
        d.values.forEach((vals, k) => {
          const rowIdx = r.r1 - 1 + k;
          while (rows.length <= rowIdx) rows.push([]);
          vals.forEach((v, c) => {
            const row = rows[rowIdx];
            while (row.length <= r.c1 + c) row.push(null);
            row[r.c1 + c] = v;
          });
        });
      }
      return done(200, {});
    }

    m = /^\/v4\/spreadsheets\/([^/:]+)\/values\/([^/]+?)(:append)?$/.exec(path);
    if (m) {
      const s = this.sheets.get(decodeURIComponent(m[1]));
      if (!s) return this.json(res, 404, { error: { code: 404 } });
      const r = parseRange(decodeURIComponent(m[2]));
      const rows = s.tabs.get(r.tab);
      if (!rows) return this.json(res, 400, { error: { code: 400, message: `no tab ${r.tab}` } });
      if (m[3] && method === 'POST') {
        const values = (JSON.parse(text) as { values: Cell[][] }).values;
        let last = rows.length;
        while (last > 0 && rows[last - 1].every((c) => c === null || c === '')) last--;
        rows.length = last;
        const first = rows.length + 1;
        rows.push(...values.map((v) => [...v]));
        const width = Math.max(...values.map((v) => v.length));
        return done(200, { updates: { updatedRange: `${r.tab}!A${first}:${colLetter(width - 1)}${first + values.length - 1}`, updatedRows: values.length } });
      }
      if (method === 'GET') {
        const out: Cell[][] = [];
        for (let k = r.r1 - 1; k < Math.min(rows.length, r.r2 === Infinity ? rows.length : r.r2); k++) {
          const row = rows[k] ?? [];
          out.push(row.slice(r.c1, r.c2 === Infinity ? undefined : r.c2 + 1));
        }
        while (out.length && out[out.length - 1].length === 0) out.pop();
        return done(200, out.length ? { range: decodeURIComponent(m[2]), values: out } : { range: decodeURIComponent(m[2]) });
      }
    }
    this.json(res, 404, { error: { code: 404, message: `fake google: ${method} ${path}` } });
  }

  private newAccess(): string {
    const t = `access-${randomUUID()}`;
    this.access.add(t);
    return t;
  }
}
