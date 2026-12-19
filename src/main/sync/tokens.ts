// Google access tokens from a refresh token: plain fetch, no Node modules, so the phone
// uses the same code as the desktop. Sign-in itself (browser + loopback) is in ./oauth.
import type { Endpoints, FetchLike } from './google-api';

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

export interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  id_token?: string;
}

export async function postForm(fetcher: FetchLike, url: string, form: Record<string, string>): Promise<TokenResponse> {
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

export function refreshAccess(o: { fetch: FetchLike; endpoints: Endpoints; client: ClientConfig; refreshToken: string }): Promise<TokenResponse> {
  return postForm(o.fetch, o.endpoints.tokenUrl, {
    grant_type: 'refresh_token',
    refresh_token: o.refreshToken,
    client_id: o.client.clientId,
    client_secret: o.client.clientSecret,
  });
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
