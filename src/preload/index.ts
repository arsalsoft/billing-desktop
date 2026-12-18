import { contextBridge, ipcRenderer } from 'electron';
import type { ShopApi } from '../shared/ipc';

const api: ShopApi = {
  appInfo: () => ipcRenderer.invoke('app:info'),
};

contextBridge.exposeInMainWorld('shop', api);
