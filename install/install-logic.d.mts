export function parseLatestYml(text: string): { version: string | null; path: string; sha512: string };
export function setupUrl(release: { assets?: { name: string; browser_download_url: string }[] }, path: string): string;
export function hexToBase64(hex: string): string;
export function checkSha512(fileBytes: Buffer, expectedBase64: string): boolean;
export function findAppExe(o: {
  appName?: string;
  shortcutTargets?: string[];
  uninstallEntries?: { DisplayName?: string; InstallLocation?: string; DisplayIcon?: string }[];
  localAppData: string;
  exists: (path: string) => boolean;
}): string | null;
