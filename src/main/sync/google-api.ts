// Plain fetch calls to Google Drive v3 and Sheets v4. No SDK.
// 401: refresh the access token once. 429 / rate-limit 403: wait with exponential backoff
// and jitter. 5xx: retry. Network down: GoogleError('offline').

export interface Endpoints {
  authUrl: string;
  tokenUrl: string;
  driveBase: string;
  sheetsBase: string;
}

export const GOOGLE_ENDPOINTS: Endpoints = {
  authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenUrl: 'https://oauth2.googleapis.com/token',
  driveBase: 'https://www.googleapis.com',
  sheetsBase: 'https://sheets.googleapis.com',
};

/** All endpoints on one test server (fake Google). */
export const endpointsAt = (base: string): Endpoints => ({
  authUrl: `${base}/o/oauth2/v2/auth`,
  tokenUrl: `${base}/token`,
  driveBase: base,
  sheetsBase: base,
});

export type GoogleErrorKind = 'offline' | 'auth' | 'rate' | 'server' | 'client';

export class GoogleError extends Error {
  constructor(
    message: string,
    readonly kind: GoogleErrorKind,
    readonly status?: number,
    /** A write may or may not have reached Google (connection lost after sending). */
    readonly uncertain = false,
  ) {
    super(message);
  }
}

export interface TokenSource {
  accessToken(): Promise<string>;
  /** Gets a new access token (after a 401). */
  refresh(): Promise<string>;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<Response>;

export interface GoogleApiOptions {
  endpoints: Endpoints;
  tokens: TokenSource;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  maxAttempts?: number;
}

const SPREADSHEET = 'application/vnd.google-apps.spreadsheet';
const FOLDER = 'application/vnd.google-apps.folder';

export class GoogleApi {
  private readonly fetch: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly maxAttempts: number;

  constructor(private readonly o: GoogleApiOptions) {
    this.fetch = o.fetch ?? ((url, init) => fetch(url, init));
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = o.random ?? Math.random;
    this.maxAttempts = o.maxAttempts ?? 6;
  }

  /** Waits 1s, 2s, 4s ... (max 32s) plus up to 1s of jitter. */
  backoffMs(attempt: number): number {
    return Math.min(32_000, 1000 * 2 ** attempt) + Math.floor(this.random() * 1000);
  }

  /**
   * idempotent = false for writes that must not happen twice (append): after a lost
   * connection or a server error they are not repeated here but reported as uncertain,
   * so the caller can first look whether the write landed.
   */
  async request<T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, body?: unknown, idempotent = true, binary = false): Promise<T> {
    let refreshed = false;
    let uncertain = false;
    let last: GoogleError | null = null;
    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      const token = await this.o.tokens.accessToken();
      let res: Response;
      try {
        res = await this.fetch(url, {
          method,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch {
        // The request may have been processed before the connection dropped.
        if (method !== 'GET') uncertain = true;
        last = new GoogleError('No connection to Google.', 'offline', undefined, uncertain);
        if (attempt >= 1 || !idempotent) throw last; // one quick retry at most, then the engine waits
        await this.sleep(this.backoffMs(0));
        continue;
      }
      if (res.ok) {
        if (binary) return Buffer.from(await res.arrayBuffer()) as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : {}) as T;
      }
      const text = await res.text().catch(() => '');
      if (res.status === 401) {
        if (refreshed) throw new GoogleError('Google sign-in is no longer valid. Connect again.', 'auth', 401);
        refreshed = true;
        await this.o.tokens.refresh();
        attempt--; // a refresh does not count as a retry
        continue;
      }
      const rateLimited = res.status === 429 || (res.status === 403 && /rate ?limit|ratelimit|quota/i.test(text));
      if (rateLimited || res.status >= 500) {
        if (res.status >= 500 && method !== 'GET') uncertain = true;
        last = new GoogleError(
          rateLimited ? 'Google asked to slow down.' : `Google had a problem (${res.status}).`,
          rateLimited ? 'rate' : 'server',
          res.status,
          uncertain,
        );
        if (!rateLimited && !idempotent) throw last; // it may have been written: look first
        await this.sleep(this.backoffMs(attempt));
        continue;
      }
      throw new GoogleError(`Google refused the request (${res.status}): ${text.slice(0, 200)}`, res.status === 403 ? 'auth' : 'client', res.status);
    }
    throw last ?? new GoogleError('Google did not answer.', 'server');
  }

  // ------------------------------------------------------------------ Drive

  async createFolder(name: string, parentId: string | null): Promise<string> {
    return this.createFile(name, FOLDER, parentId);
  }

  async createSpreadsheetFile(name: string, parentId: string | null): Promise<string> {
    return this.createFile(name, SPREADSHEET, parentId);
  }

  private async createFile(name: string, mimeType: string, parentId: string | null): Promise<string> {
    const r = await this.request<{ id: string }>('POST', `${this.o.endpoints.driveBase}/drive/v3/files?fields=id`, {
      name,
      mimeType,
      ...(parentId ? { parents: [parentId] } : {}),
    });
    return r.id;
  }

  /** A spreadsheet this app made, as an .xlsx file (Drive export). */
  async exportXlsx(fileId: string): Promise<Buffer> {
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    return this.request<Buffer>('GET', `${this.o.endpoints.driveBase}/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent(mime)}`, undefined, true, true);
  }

  // ----------------------------------------------------------------- Sheets

  private sheet(id: string) {
    return `${this.o.endpoints.sheetsBase}/v4/spreadsheets/${encodeURIComponent(id)}`;
  }

  /** Renames the first tab and adds the others (a new spreadsheet has one tab, id 0). */
  async setTabs(spreadsheetId: string, tabs: string[]): Promise<void> {
    const requests: unknown[] = [{ updateSheetProperties: { properties: { sheetId: 0, title: tabs[0] }, fields: 'title' } }];
    for (const t of tabs.slice(1)) requests.push({ addSheet: { properties: { title: t } } });
    await this.request('POST', `${this.sheet(spreadsheetId)}:batchUpdate`, { requests });
  }

  /** Appends rows; returns the first and last row numbers written. */
  async append(spreadsheetId: string, tab: string, rows: unknown[][]): Promise<{ firstRow: number; lastRow: number }> {
    const range = encodeURIComponent(`${tab}!A1`);
    const r = await this.request<{ updates?: { updatedRange?: string } }>(
      'POST',
      `${this.sheet(spreadsheetId)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { values: rows },
      false,
    );
    const m = /![A-Z]+(\d+)(?::[A-Z]+(\d+))?$/.exec(r.updates?.updatedRange ?? '');
    const first = m ? Number(m[1]) : 0;
    return { firstRow: first, lastRow: m ? Number(m[2] ?? m[1]) : 0 };
  }

  async getValues(spreadsheetId: string, range: string): Promise<string[][]> {
    const r = await this.request<{ values?: unknown[][] }>(
      'GET',
      `${this.sheet(spreadsheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=UNFORMATTED_VALUE`,
    );
    return (r.values ?? []).map((row) => row.map((c) => (c === null || c === undefined ? '' : String(c))));
  }

  /** Writes several ranges in one call. */
  async writeRanges(spreadsheetId: string, data: { range: string; values: unknown[][] }[]): Promise<void> {
    if (data.length === 0) return;
    await this.request('POST', `${this.sheet(spreadsheetId)}/values:batchUpdate`, { valueInputOption: 'RAW', data });
  }
}
