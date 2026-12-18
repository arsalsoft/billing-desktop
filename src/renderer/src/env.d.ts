import type { ShopBridge } from '../../shared/ipc';

declare global {
  interface Window {
    shop: ShopBridge;
  }
}
