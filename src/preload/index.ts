import { contextBridge, ipcRenderer } from 'electron';

// Doors into the main process: app info, api calls by name, and receipts (print / PDF).
contextBridge.exposeInMainWorld('shop', {
  appInfo: () => ipcRenderer.invoke('app:info'),
  call: (method: string, args: unknown[]) => ipcRenderer.invoke('api', method, args),
  receipt: {
    printers: () => ipcRenderer.invoke('receipt:printers'),
    print: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:print', req, opts),
    pdf: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:pdf', req, opts),
    share: (req: unknown, opts?: unknown) => ipcRenderer.invoke('receipt:share', req, opts),
  },
});
