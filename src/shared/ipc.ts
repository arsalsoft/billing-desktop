import type { AppInfo } from './api-types';

/** Activation state as the screen sees it. */
export interface LicenseView {
  unlocked: boolean;
  reason: 'no-key' | 'bad-key' | 'wrong-machine' | 'expired' | 'revoked' | null;
  machineCode: string;
  license: { licenseId: string; shopId: string; shopName: string; expiresAt: string | null; features: string[] } | null;
  expiresInDays: number | null;
  clockBack: boolean;
  devUnlocked: boolean;
  phone: string;
  publicKeyIsTest: boolean;
  packaged: boolean;
  weakMachineCode: boolean;
  lastRevocationCheckAt: string | null;
}
import type { Paper, ReceiptRequest } from './receipt/types';

export type ReceiptResult = { ok: true; path?: string; warning?: string } | { ok: false; error: string; code?: string };
export interface ReceiptCallOptions {
  paper?: Paper;
  filePath?: string;
}
export interface PrinterEntry {
  name: string;
  displayName: string;
  isDefault: boolean;
  offline: boolean;
  health: 'ok' | 'offline' | 'error' | 'unknown';
}

/** What the preload script exposes as window.shop. */
export interface ShopBridge {
  /** null while locked. */
  appInfo(): Promise<AppInfo>;
  license: {
    status(): Promise<LicenseView>;
    activate(key: string): Promise<{ ok: boolean; error: string | null; status: LicenseView }>;
    copyCode(): Promise<boolean>;
    /** Called when the lock state may have changed (revocation check, expiry). Returns an unsubscribe. */
    onChanged(cb: () => void): () => void;
  };
  call(method: string, args: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
  receipt: {
    printers(): Promise<PrinterEntry[]>;
    print(req: ReceiptRequest, opts?: ReceiptCallOptions): Promise<ReceiptResult>;
    pdf(req: ReceiptRequest, opts?: ReceiptCallOptions): Promise<ReceiptResult>;
    share(req: ReceiptRequest, opts?: ReceiptCallOptions): Promise<ReceiptResult>;
  };
}
