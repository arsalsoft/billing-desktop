import { contextBridge, ipcRenderer } from 'electron';

// Only two doors into the main process: app info, and api calls by name.
contextBridge.exposeInMainWorld('shop', {
  appInfo: () => ipcRenderer.invoke('app:info'),
  call: (method: string, args: unknown[]) => ipcRenderer.invoke('api', method, args),
});
