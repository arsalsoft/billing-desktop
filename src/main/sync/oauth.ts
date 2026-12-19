// Google sign-in for an installed app: system browser, loopback redirect on 127.0.0.1,
// PKCE (S256). Scope: drive.file (only files this app made) + openid email (to show
// which account is linked). Tokens are never logged.
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Endpoints, FetchLike } from './google-api';
import { postForm, type ClientConfig, type TokenResponse } from './tokens';

export { parseClientConfig, refreshAccess, TokenManager, type ClientConfig, type TokenResponse } from './tokens';

export const SCOPES = ['https://www.googleapis.com/auth/drive.file', 'openid', 'email'];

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
