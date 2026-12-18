// The screen's only way to data: named requests to the main process.
import type { ShopApi } from '../../db/api';

export const api = new Proxy({} as ShopApi, {
  get(_t, method: string) {
    return async (...args: unknown[]) => {
      const r = await window.shop.call(method, args);
      if (!r.ok) throw new Error(r.error);
      return r.value;
    };
  },
});

export const newId = (): string => crypto.randomUUID();
