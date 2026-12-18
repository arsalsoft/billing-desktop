// The checks install.ps1 makes, in Node, so tests can cover them:
// read latest.yml, find the setup file in the release, compare SHA-512 (base64).
import { createHash } from 'node:crypto';

/** version, path and sha512 from the top level of latest.yml (same rules as install.ps1). */
export function parseLatestYml(text) {
  const out = { version: null, path: null, sha512: null };
  for (const line of String(text).split(/\r?\n/)) {
    let m;
    if ((m = /^version:\s*(.+?)\s*$/.exec(line))) out.version = m[1].replace(/^['"]|['"]$/g, '');
    else if ((m = /^path:\s*(.+?)\s*$/.exec(line))) out.path = m[1].replace(/^['"]|['"]$/g, '');
    else if ((m = /^sha512:\s*(.+?)\s*$/.exec(line))) out.sha512 = m[1].replace(/^['"]|['"]$/g, '');
  }
  if (!out.path || !out.sha512) throw new Error('latest.yml does not name the setup file and its checksum.');
  return out;
}

/** The download address of the setup file named in latest.yml. */
export function setupUrl(release, path) {
  const asset = (release.assets ?? []).find((a) => a.name === path);
  if (!asset) throw new Error(`the release has no file ${path}.`);
  return asset.browser_download_url;
}

/** Hex (Get-FileHash) to base64 (latest.yml), as install.ps1 does. */
export function hexToBase64(hex) {
  return Buffer.from(hex, 'hex').toString('base64');
}

export function checkSha512(fileBytes, expectedBase64) {
  const hex = createHash('sha512').update(fileBytes).digest('hex').toUpperCase();
  return hexToBase64(hex) === expectedBase64;
}

/**
 * Where the installed app is, the way install.ps1 looks for it:
 * a) desktop / start menu shortcut target, b) the uninstall entry (InstallLocation, then
 * DisplayIcon without ",0"), c) Programs\shop-billing, then Programs\ArsalSoft Billing.
 * exists(path) tells whether a file is there. Paths are Windows paths.
 */
export function findAppExe({ appName = 'ArsalSoft Billing', shortcutTargets = [], uninstallEntries = [], localAppData, exists }) {
  const exe = `${appName}.exe`;
  const join = (a, b) => `${a.replace(/[\\/]+$/, '')}\\${b}`;
  for (const t of shortcutTargets) if (t && exists(t)) return t;
  for (const e of uninstallEntries) {
    if (!e?.DisplayName || !e.DisplayName.startsWith(appName)) continue;
    if (e.InstallLocation) {
      const p = join(e.InstallLocation, exe);
      if (exists(p)) return p;
    }
    if (e.DisplayIcon) {
      const p = e.DisplayIcon.replace(/,\s*-?\d+$/, '').replace(/^"|"$/g, '');
      if (p && exists(p)) return p;
    }
  }
  for (const folder of ['shop-billing', appName]) {
    const p = join(localAppData, `Programs\\${folder}\\${exe}`);
    if (exists(p)) return p;
  }
  return null;
}
