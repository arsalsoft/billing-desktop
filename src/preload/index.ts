import { contextBridge, ipcRenderer } from 'electron';

// Doors into the main process: app info, api calls by name, and receipts (print / PDF).
contextBridge.exposeInMainWorld('shop', {
  appInfo: () => ipcRenderer.invoke('app:info'),
  license: {
    status: () => ipcRenderer.invoke('license:status'),
    activate: (key: string) => ipcRenderer.invoke('license:activate', key),
    copyCode: () => ipcRenderer.invoke('license:copyCode'),
    onChanged: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on('license:changed', listener);
      return () => ipcRenderer.removeListener('license:changed', listener);
    },
  },
  call: (method: string, args: unknown[]) => ipcRenderer.invoke('api', method, args),
  backup: {
    status: () => ipcRenderer.invoke('backup:status'),
    connect: () => ipcRenderer.invoke('backup:connect'),
    disconnect: () => ipcRenderer.invoke('backup:disconnect'),
    sendNow: () => ipcRenderer.invoke('backup:sendNow'),
    openFolder: () => ipcRenderer.invoke('backup:openFolder'),
    conflicts: () => ipcRenderer.invoke('backup:conflicts'),
    online: () => ipcRenderer.invoke('backup:online'),
    onChanged: (cb: () => void) => {
      const listener = () => cb();
      ipcRenderer.on('backup:changed', listener);
      return () => ipcRenderer.removeListener('backup:changed', listener);
    },
  },
  receipt: {
    printers: () => ipcRenderer.invoke('receipt:printers'),
    print: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:print', req, opts),
    pdf: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:pdf', req, opts),
    share: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:share', req, opts),
  },
});
