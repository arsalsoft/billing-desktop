import type { ShopApi } from '../../shared/ipc';

declare global {
  interface Window {
    shop: ShopApi;
  }
}
