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
  receipt: {
    printers: () => ipcRenderer.invoke('receipt:printers'),
    print: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:print', req, opts),
    pdf: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:pdf', req, opts),
    share: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:share', req, opts),
  },
});
