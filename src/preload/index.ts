import { contextBridge, ipcRenderer, webFrame } from 'electron';

// Doors into the main process: app info, api calls by name, and receipts (print / PDF).
contextBridge.exposeInMainWorld('shop', {
  /** Everything on the screen bigger (1 = as designed) */
  setZoom: (factor: number) => webFrame.setZoomFactor(Math.min(2, Math.max(0.5, Number(factor) || 1))),
  appInfo: () => ipcRenderer.invoke('app:info'),
  problem: () => ipcRenderer.invoke('app:problem'),
  importOld: () => ipcRenderer.invoke('data:importOld'),
  makeReminders: (partyIds: string[]) => ipcRenderer.invoke('reminder:make', partyIds),
  localBackup: {
    status: () => ipcRenderer.invoke('localBackup:status'),
    chooseFolder: () => ipcRenderer.invoke('localBackup:chooseFolder'),
    now: () => ipcRenderer.invoke('localBackup:now'),
    restore: (name: string) => ipcRenderer.invoke('localBackup:restore', name),
    onChanged: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on('localBackup:changed', listener);
      return () => ipcRenderer.removeListener('localBackup:changed', listener);
    },
  },
  auth: {
    status: () => ipcRenderer.invoke('auth:status'),
    login: (userId: string, pin: string) => ipcRenderer.invoke('auth:login', userId, pin),
    logout: () => ipcRenderer.invoke('auth:logout'),
  },
  update: {
    status: () => ipcRenderer.invoke('update:status'),
    check: () => ipcRenderer.invoke('update:check'),
    restart: () => ipcRenderer.invoke('update:restart'),
    onChanged: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on('update:changed', listener);
      return () => ipcRenderer.removeListener('update:changed', listener);
    },
  },
  license: {
    status: () => ipcRenderer.invoke('license:status'),
    activate: (key: string) => ipcRenderer.invoke('license:activate', key),
    checkNow: () => ipcRenderer.invoke('license:checkNow'),
    setShopCode: (code: string) => ipcRenderer.invoke('license:setShopCode', code),
    lockNow: () => ipcRenderer.invoke('license:lockNow'),
    switchMode: () => ipcRenderer.invoke('license:switchMode'),
    copyCode: () => ipcRenderer.invoke('license:copyCode'),
    onChanged: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on('license:changed', listener);
      return () => ipcRenderer.removeListener('license:changed', listener);
    },
  },
  call: (method: string, args: unknown[]) => ipcRenderer.invoke('api', method, args),
  phones: {
    passStatus: () => ipcRenderer.invoke('phones:passStatus'),
    makePass: () => ipcRenderer.invoke('phones:makePass'),
  },
  backup: {
    status: () => ipcRenderer.invoke('backup:status'),
    connect: () => ipcRenderer.invoke('backup:connect'),
    disconnect: () => ipcRenderer.invoke('backup:disconnect'),
    sendNow: () => ipcRenderer.invoke('backup:sendNow'),
    openFolder: () => ipcRenderer.invoke('backup:openFolder'),
    conflicts: () => ipcRenderer.invoke('backup:conflicts'),
    online: () => ipcRenderer.invoke('backup:online'),
    setDeviceName: (name: string) => ipcRenderer.invoke('backup:setDeviceName', name),
    downloadFromDrive: (from: string | null, to: string | null) => ipcRenderer.invoke('backup:downloadDrive', from, to),
    onChanged: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on('backup:changed', listener);
      return () => ipcRenderer.removeListener('backup:changed', listener);
    },
  },
  download: {
    run: (request: unknown, format: string) => ipcRenderer.invoke('download:run', request, format),
    folder: () => ipcRenderer.invoke('download:folder'),
    chooseFolder: () => ipcRenderer.invoke('download:chooseFolder'),
    showFile: (path?: string) => ipcRenderer.invoke('download:showFile', path),
    openFile: (path: string) => ipcRenderer.invoke('download:openFile', path),
    print: (request: unknown) => ipcRenderer.invoke('download:print', request),
    onProgress: (cb: (p: unknown) => void) => {
      const listener = (_e: unknown, p: unknown) => cb(p);
      ipcRenderer.on('download:progress', listener);
      return () => ipcRenderer.removeListener('download:progress', listener);
    },
  },
  receipt: {
    printers: () => ipcRenderer.invoke('receipt:printers'),
    print: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:print', req, opts),
    pdf: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:pdf', req, opts),
    share: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:share', req, opts),
    openPdf: () => ipcRenderer.invoke('receipt:openPdf'),
  },
});
