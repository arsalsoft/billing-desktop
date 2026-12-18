/** Shapes passed between the main process and the screen. */
export interface AppInfo {
  productName: string;
  version: string;
  deviceId: string;
}

export interface ShopApi {
  appInfo(): Promise<AppInfo>;
}
