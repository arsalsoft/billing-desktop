// Google sign-in for an installed app: system browser, loopback redirect on 127.0.0.1,
// PKCE (S256). Scope: drive.file (only files this app made) + openid email (to show
// which account is linked). Tokens are never logged.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Endpoints, FetchLike } from './google-api';

export const SCOPES = ['https://www.googleapis.com/auth/drive.file', 'openid', 'email'];

export interface ClientConfig {
  clientId: string;
  clientSecret: string;
}

/** Reads Google's "installed app" JSON ({ installed: { client_id, client_secret, ... } }). */
export function parseClientConfig(text: string): ClientConfig | null {
  try {
    const o = JSON.parse(text) as { installed?: { client_id?: unknown; client_secret?: unknown } };
    const id = o.installed?.client_id;
    const secret = o.installed?.client_secret;
    if (typeof id === 'string' && id && typeof secret === 'string') return { clientId: id, clientSecret: secret };
    return null;
  } catch {
    return null;
  }
}

const b64url = (b: Buffer) => b.toString('base64url');

export function makePkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(48));
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) };
}

export function authUrl(o: { endpoints: Endpoints; clientId: string; redirectUri: string; challenge: string; state: string }): string {
  const q = new URLSearchParams({
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    code_challenge: o.challenge,
    code_challenge_method: 'S256',
    state: o.state,
    access_type: 'offline',
    prompt: 'consent',
  });
  return `${o.endpoints.authUrl}?${q}`;
}

export interface Loopback {
  redirectUri: string;
  waitForCode(state: string, timeoutMs: number): Promise<string>;
  close(): void;
}

const PAGE = (text: string) =>
  `<!doctype html><meta charset="utf-8"><title>Google Drive</title><body style="font-family:Segoe UI,Arial,sans-serif;padding:40px"><h2>${text}</h2><p>You can close this window and go back to the app.</p></body>`;

/** A one-time web server on 127.0.0.1 with a random port that receives Google's redirect. */
export async function startLoopback(): Promise<Loopback> {
  let resolveCode: (c: string) => void = () => undefined;
  let rejectCode: (e: Error) => void = () => undefined;
  let expectedState = '';
  const got = new Promise<string>((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });
  got.catch(() => undefined);
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/') {
      res.writeHead(404).end();
      return;
    }
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (error || !code || state !== expectedState) {
      res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE('Google Drive was not connected.'));
      rejectCode(new Error(error === 'access_denied' ? 'Sign-in was cancelled.' : 'Sign-in did not finish.'));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(PAGE('Google Drive is connected.'));
    resolveCode(code);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    redirectUri: `http://127.0.0.1:${port}`,
    waitForCode: (state, timeoutMs) => {
      expectedState = state;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<string>((_, rej) => {
        timer = setTimeout(() => rej(new Error('Sign-in took too long. Try again.')), timeoutMs);
      });
      return Promise.race([got, timeout]).finally(() => clearTimeout(timer));
    },
    close: () => server.close(),
  };
}

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
}

async function postForm(fetcher: FetchLike, url: string, form: Record<string, string>): Promise<TokenResponse> {
  const res = await fetcher(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    let reason = '';
    try {
      reason = (JSON.parse(text) as { error?: string }).error ?? '';
    } catch {
      reason = '';
    }
    const err = new Error(reason === 'invalid_grant' ? 'Google sign-in is no longer valid. Connect again.' : `Google sign-in failed (${res.status}).`);
    (err as Error & { invalidGrant?: boolean }).invalidGrant = reason === 'invalid_grant';
    throw err;
  }
  return JSON.parse(text) as TokenResponse;
}

export function exchangeCode(o: {
  fetch: FetchLike;
  endpoints: Endpoints;
  client: ClientConfig;
  code: string;
  verifier: string;
  redirectUri: string;
}): Promise<TokenResponse> {
  return postForm(o.fetch, o.endpoints.tokenUrl, {
    grant_type: 'authorization_code',
    code: o.code,
    code_verifier: o.verifier,
    redirect_uri: o.redirectUri,
    client_id: o.client.clientId,
    client_secret: o.client.clientSecret,
  });
}

export function refreshAccess(o: { fetch: FetchLike; endpoints: Endpoints; client: ClientConfig; refreshToken: string }): Promise<TokenResponse> {
  return postForm(o.fetch, o.endpoints.tokenUrl, {
    grant_type: 'refresh_token',
    refresh_token: o.refreshToken,
    client_id: o.client.clientId,
    client_secret: o.client.clientSecret,
  });
}

/** The account e-mail from the id token, only to show which account is linked (not a security check). */
export function emailFromIdToken(idToken: string | undefined): string | null {
  if (!idToken) return null;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8')) as { email?: string };
    return typeof payload.email === 'string' ? payload.email : null;
  } catch {
    return null;
  }
}

/** Holds the refresh token; hands out access tokens, refreshing them when they expire. */
export class TokenManager {
  private access: string | null = null;
  private expiresAt = 0;

  constructor(
    private readonly o: { fetch: FetchLike; endpoints: Endpoints; client: ClientConfig; refreshToken: string; now?: () => number },
  ) {}

  private now() {
    return this.o.now ? this.o.now() : Date.now();
  }

  async accessToken(): Promise<string> {
    if (this.access && this.now() < this.expiresAt - 60_000) return this.access;
    return this.refresh();
  }

  async refresh(): Promise<string> {
    let r: TokenResponse;
    try {
      r = await refreshAccess({ fetch: this.o.fetch, endpoints: this.o.endpoints, client: this.o.client, refreshToken: this.o.refreshToken });
    } catch (err) {
      if ((err as { invalidGrant?: boolean }).invalidGrant) throw Object.assign(err as Error, { kind: 'auth' });
      // network trouble while refreshing counts as offline
      if (err instanceof TypeError) throw Object.assign(new Error('No connection to Google.'), { kind: 'offline' });
      throw err;
    }
    this.access = r.access_token;
    this.expiresAt = this.now() + (r.expires_in ?? 3600) * 1000;
    return this.access;
  }
}
