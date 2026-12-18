import type { AppInfo } from './api-types';

/** What the preload script exposes as window.shop. */
export interface ShopBridge {
  appInfo(): Promise<AppInfo>;
  call(method: string, args: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
}
