// The few things only Android can do, from the app's own small plugin
// (android/app/src/main/java/com/arsalsoft/billing/ShopAppPlugin.java):
//   builtInPass:   the phone pass built into a shop APK (assets/shop-pass.json), or null
//   downloadUpdate: downloads an update APK to the app's cache, with its SHA-512
//   installUpdate:  opens Android's installer for it
// In the web build (screenshots) there is no Android: a pass can be handed in for made-up data.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import type { KeyValue } from './license';

export interface ShopAppPlugin {
  builtInPass(): Promise<{ text: string | null }>;
  downloadUpdate(o: { url: string; fileName: string }): Promise<{ path: string; sha512: string; size: number }>;
  installUpdate(o: { path: string }): Promise<{ started: boolean; needsPermission: boolean }>;
}

export const isAndroid = () => Capacitor.getPlatform() === 'android';

export const ShopApp = registerPlugin<ShopAppPlugin>('ShopApp', {
  web: () => ({
    builtInPass: async () => ({ text: (globalThis as { __PHONE_PASS__?: string }).__PHONE_PASS__ ?? null }),
    downloadUpdate: async () => {
      throw new Error('Updates work in the installed phone app.');
    },
    installUpdate: async () => ({ started: false, needsPermission: false }),
  }),
});

/** The app's private key/value storage (Android SharedPreferences; the browser's storage on the web). */
export const appStorage: KeyValue = {
  get: async (key) => (await Preferences.get({ key })).value,
  set: async (key, value) => {
    await Preferences.set({ key, value });
  },
};
