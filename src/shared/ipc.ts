import type { AppInfo } from './api-types';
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
  appInfo(): Promise<AppInfo>;
  call(method: string, args: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; error: string }>;
  receipt: {
    printers(): Promise<PrinterEntry[]>;
    print(req: ReceiptRequest, opts?: ReceiptCallOptions): Promise<ReceiptResult>;
    pdf(req: ReceiptRequest, opts?: ReceiptCallOptions): Promise<ReceiptResult>;
    share(req: ReceiptRequest, opts?: ReceiptCallOptions): Promise<ReceiptResult>;
  };
}
