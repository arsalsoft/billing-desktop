// Electron side of the activation lock.
import { join } from 'node:path';
import { app } from 'electron';
import { devMachineCode, devShopMode, devSkipRevocation, devUnlockAllowed } from './dev';
import { readMachineParts } from './machine';
import { LicenseManager } from './manager';
import { PUBLIC_KEY_PEM } from './public-key';
import type { Fetcher } from './revocation';

/** License files live in the app data folder, beside the database. */
export function createLicenseManager(): LicenseManager {
  return new LicenseManager({
    dir: join(app.getPath('userData'), 'license'),
    publicKeyPem: PUBLIC_KEY_PEM,
    readMachineParts,
    machineCodeOverride: devMachineCode(app.isPackaged, process.env),
    devUnlock: devUnlockAllowed(app.isPackaged, process.env),
    devMode: () => devShopMode(app.isPackaged, process.env),
    fetcher: devSkipRevocation(app.isPackaged, process.env) ? null : (globalThis.fetch as unknown as Fetcher),
    // ArsalSoft's shop list (on / off per shop and computer); the shop code saved on setup day
    listFetcher: devSkipRevocation(app.isPackaged, process.env) ? null : (globalThis.fetch as unknown as Fetcher),
    shopFile: join(app.getPath('userData'), 'shop.json'),
    log: (m) => console.log(`[license] ${m}`),
  });
}
