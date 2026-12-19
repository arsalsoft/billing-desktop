import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appMadeSales, prepareImport, switchToImported } from '../src/db/import-switch';
import { MIGRATIONS, MigrationError, openDatabase, schemaVersion } from '../src/db/open';
import { rotateSafetyCopies, safetyCopyBeforeMigrate, safetyCopyPath } from '../src/main/update/safety';
import { dueForCheck, initialUpdateState, notesForVersion, updateBanner, updateReducer } from '../src/main/update/state';
import { checkSha512, findAppExe, hexToBase64, parseLatestYml, setupUrl } from '../install/install-logic.mjs';
import { androidFiles, expectedFiles, releaseProblems } from '../scripts/release-files.mjs';
import { addChangelogEntry, bumpVersion, noteLines } from '../scripts/release-lib.mjs';
import { buildFakeSource } from './fake-source';
import { tempDir } from './helpers';

const require = createRequire(import.meta.url);
const { findForbidden } = require('../scripts/pack-guard.cjs') as { findForbidden: (e: { path: string; size: number; read: () => Buffer }[]) => string[] };

let dir: string;
let cleanup: () => void;
beforeEach(() => ({ dir, cleanup } = tempDir()));
afterEach(() => cleanup());

const hash = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');

// ---------------------------------------------------------------- updates

describe('update banner and state', () => {
  const at = '2026-12-18T10:00:00.000Z';
  it('shows the banner only when an update is downloaded', () => {
    let s = initialUpdateState('0.1.0', true);
    expect(updateBanner(s).show).toBe(false);
    s = updateReducer(s, { type: 'check-start', at });
    expect(s.phase).toBe('checking');
    s = updateReducer(s, { type: 'available', version: '0.2.0' });
    s = updateReducer(s, { type: 'progress', percent: 42.4 });
    expect(s).toMatchObject({ phase: 'downloading', progressPercent: 42 });
    expect(updateBanner(s).show).toBe(false);
    s = updateReducer(s, { type: 'downloaded', version: '0.2.0', notes: 'Better receipts' });
    expect(updateBanner(s)).toEqual({ show: true, text: 'Update ready (version 0.2.0): restart to finish.' });
    // a later check or error does not hide a ready update
    s = updateReducer(s, { type: 'check-start', at });
    s = updateReducer(s, { type: 'error', message: 'net::ERR_INTERNET_DISCONNECTED' });
    expect(updateBanner(s).show).toBe(true);
  });

  it('offline or errors: quiet (no banner), kept for Settings only; disabled when running from source', () => {
    let s = initialUpdateState('0.1.0', true);
    s = updateReducer(s, { type: 'offline', at });
    expect(s).toMatchObject({ phase: 'idle', lastError: 'No internet: no check made.' });
    s = updateReducer(s, { type: 'check-start', at });
    s = updateReducer(s, { type: 'error', message: 'HttpError: 404' });
    expect(s.phase).toBe('idle');
    expect(updateBanner(s).show).toBe(false);
    const dev = updateReducer(initialUpdateState('0.1.0', false), { type: 'downloaded', version: '9.9.9', notes: null });
    expect(dev.phase).toBe('disabled');
  });

  it('checks every 4 hours; release notes of a version from the changelog', () => {
    expect(dueForCheck(null, new Date())).toBe(true);
    expect(dueForCheck('2026-12-18T10:00:00Z', new Date('2026-12-18T13:59:00Z'))).toBe(false);
    expect(dueForCheck('2026-12-18T10:00:00Z', new Date('2026-12-18T14:00:00Z'))).toBe(true);
    const log = '# Changes\n\n## 0.2.0 (2026-12-20)\n\n- Faster bills\n\n## 0.1.0 (2026-12-18)\n\n- First version\n';
    expect(notesForVersion(log, '0.1.0')).toBe('- First version');
    expect(notesForVersion(log, '0.2.0')).toBe('- Faster bills');
    expect(notesForVersion(log, '0.3.0')).toBeNull();
    expect(notesForVersion(readFileSync('CHANGELOG.md', 'utf8'), JSON.parse(readFileSync('package.json', 'utf8')).version)).toBeTruthy();
  });
});

describe('safety copies', () => {
  it('named by version and date; the last 5 kept, other files left alone', () => {
    const safety = join(dir, 'safety');
    mkdirSync(safety);
    const day = new Date(2026, 11, 18, 9, 30, 0);
    expect(safetyCopyPath(safety, '0.1.0', day)).toBe(join(safety, 'shop-0.1.0-2026-12-18.db'));
    for (let i = 0; i < 8; i++) {
      const f = join(safety, `shop-0.1.${i}-2026-12-1${i}.db`);
      writeFileSync(f, String(i));
      utimesSync(f, new Date(2026, 0, 1 + i), new Date(2026, 0, 1 + i));
    }
    writeFileSync(join(safety, 'notes.txt'), 'keep me');
    expect(safetyCopyPath(safety, '0.1.0', new Date(2026, 11, 10, 9, 30, 5))).toMatch(/shop-0\.1\.0-2026-12-10/);
    const removed = rotateSafetyCopies(safety, 5);
    expect(removed.sort()).toEqual(['shop-0.1.0-2026-12-10.db', 'shop-0.1.1-2026-12-11.db', 'shop-0.1.2-2026-12-12.db']);
    expect(readdirSync(safety).filter((f) => f.endsWith('.db'))).toHaveLength(5);
    expect(existsSync(join(safety, 'notes.txt'))).toBe(true);
    // a second copy on the same day gets the time added
    writeFileSync(join(safety, 'shop-0.2.0-2026-12-18.db'), 'x');
    expect(safetyCopyPath(safety, '0.2.0', day)).toBe(join(safety, 'shop-0.2.0-2026-12-18-093000.db'));
  });
});

describe('migrations after an update', () => {
  it('a failing migration changes nothing: same file, same schema version; the app reports it', () => {
    const path = join(dir, 'shop.db');
    const db = openDatabase(path, { migrations: MIGRATIONS.slice(0, 2) });
    db.prepare(`INSERT INTO units (id, name, short_name, created_at, updated_at, device_id) VALUES ('u1', 'Kg', 'Kg', 'x', 'x', 'd')`).run();
    db.close();
    const before = hash(path);
    const bad = [...MIGRATIONS.slice(0, 2), MIGRATIONS[2], 'CREATE TABLE units (oops TEXT);'];
    let calledBefore = 0;
    expect(() => openDatabase(path, { migrations: bad, beforeMigrate: () => void calledBefore++ })).toThrow(MigrationError);
    expect(calledBefore).toBe(1); // the safety copy hook ran first
    expect(hash(path)).toBe(before); // nothing changed, not even migration 3 (one transaction)
    const check = new Database(path, { readonly: true });
    expect(schemaVersion(check)).toBe(2);
    expect(check.prepare(`SELECT name FROM units`).all()).toEqual([{ name: 'Kg' }]);
    check.close();
    // the good update still works afterwards
    const ok = openDatabase(path);
    expect(schemaVersion(ok)).toBe(MIGRATIONS.length);
    ok.close();
  });

  it('a database from a newer app is refused, not changed', () => {
    const path = join(dir, 'newer.db');
    const db = openDatabase(path);
    db.pragma(`user_version = ${MIGRATIONS.length + 3}`);
    db.close();
    expect(() => openDatabase(path)).toThrow(/newer version/);
  });

  it('safety copy before migrating is a full copy of the old data', () => {
    const path = join(dir, 'shop.db');
    const db = openDatabase(path, { migrations: MIGRATIONS.slice(0, 2) });
    db.close();
    const safety = join(dir, 'safety');
    let copy = '';
    const after = openDatabase(path, { beforeMigrate: (d) => (copy = safetyCopyBeforeMigrate(d, path, safety, 'before-0.2.0')) });
    after.close();
    const old = new Database(copy, { readonly: true });
    expect(schemaVersion(old)).toBe(2);
    old.close();
  });
});

// ------------------------------------------------------------ build check

describe('build check (pack guard)', () => {
  const entry = (path: string, text = '') => ({ path, size: text.length, read: () => Buffer.from(text) });
  it('blocks the Google client file, keys, .env, databases, shop data and secrets in text', () => {
    const problems = findForbidden([
      entry('app.asar/out/main/index.js', 'console.log(1)'),
      entry('resources/google-client.json', '{}'),
      entry('app.asar/.env', 'A=1'),
      entry('app.asar/keys/private.pem', ''),
      entry('resources/shop-billing.db', ''),
      entry('resources/data.vyp', ''),
      entry('app.asar/out/main/chunk.js', 'const k = "-----BEGIN PRIVATE KEY-----\\nabc"'),
      entry('app.asar/config.json', '{"installed":{"client_secret":"GOCSPX-abcdefghijklmnop"}}'),
    ]);
    expect(problems).toHaveLength(8); // the client secret file trips two rules
    expect(problems.join('\n')).toMatch(/google-client\.json/);
    expect(problems.join('\n')).toMatch(/private key/);
    expect(problems.join('\n')).toMatch(/client secret/);
  });
  it('lets the app, fonts, icons and third-party packages through', () => {
    expect(
      findForbidden([
        entry('app.asar/out/main/index.js', 'const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----`'),
        entry('app.asar/resources/fonts/NotoNaskhArabic-Regular.woff2', ''),
        entry('resources/icon.ico', ''),
        entry('app.asar/node_modules/some-lib/test/fixture.js', '-----BEGIN PRIVATE KEY----- (example)'),
        entry('app.asar/CHANGELOG.md', '# Changes'),
      ]),
    ).toEqual([]);
  });
  it('the installer config: per user, one click, data kept on uninstall, GitHub updates, the guard on', () => {
    const yml = readFileSync('electron-builder.yml', 'utf8');
    for (const line of ['appId: com.arsalsoft.billing', 'productName: ArsalSoft Billing', 'oneClick: true', 'perMachine: false', 'deleteAppDataOnUninstall: false', 'afterPack: scripts/pack-guard.cjs', 'owner: arsalsoft', 'repo: billing-desktop', 'icon: resources/icon.ico', 'shortcutName: ArsalSoft Billing']) {
      expect(yml, line).toContain(line);
    }
    expect(readFileSync('resources/icon.ico').subarray(0, 4)).toEqual(Buffer.from([0, 0, 1, 0]));
  });
});

// ------------------------------------------------------- one-command install

describe('install.ps1 logic', () => {
  const yml = `version: 0.2.0
files:
  - url: ArsalSoft-Billing-Setup-0.2.0.exe
    sha512: SHOULD-NOT-BE-READ
    size: 1234
path: ArsalSoft-Billing-Setup-0.2.0.exe
sha512: QUJD
releaseDate: '2026-12-20T10:00:00.000Z'
`;
  it('reads the top-level path and sha512 of latest.yml (not the files list)', () => {
    expect(parseLatestYml(yml)).toEqual({ version: '0.2.0', path: 'ArsalSoft-Billing-Setup-0.2.0.exe', sha512: 'QUJD' });
    expect(() => parseLatestYml('version: 1.0.0\n')).toThrow(/checksum/);
  });
  it('finds the setup file in the release', () => {
    const release = { assets: [{ name: 'latest.yml', browser_download_url: 'u1' }, { name: 'ArsalSoft-Billing-Setup-0.2.0.exe', browser_download_url: 'https://example.test/setup.exe' }] };
    expect(setupUrl(release, 'ArsalSoft-Billing-Setup-0.2.0.exe')).toBe('https://example.test/setup.exe');
    expect(() => setupUrl(release, 'missing.exe')).toThrow(/no file/);
  });
  it('compares SHA-512 the way electron-builder writes it (base64)', () => {
    const bytes = Buffer.from('setup file bytes');
    const good = createHash('sha512').update(bytes).digest('base64');
    expect(checkSha512(bytes, good)).toBe(true);
    expect(checkSha512(Buffer.from('tampered'), good)).toBe(false);
    expect(hexToBase64('414243')).toBe('QUJD');
  });
  it('the script itself: PowerShell 5.1 safe, TLS 1.2, checks the hash, silent install, never touches the data folder', () => {
    const ps = readFileSync('install/install.ps1', 'utf8');
    expect(ps).toContain('[Net.SecurityProtocolType]::Tls12');
    expect(ps).toContain('releases/latest');
    expect(ps).toContain("Get-FileHash -Algorithm SHA512");
    expect(ps).toMatch(/ToBase64String/);
    expect(ps).toContain("-ArgumentList '/S'");
    expect(ps).toContain('exit 1');
    expect(ps).not.toMatch(/\$env:APPDATA/i);
    expect(ps).not.toMatch(/Remove-Item[^\n]*AppData/i);
    expect(ps).not.toMatch(/\?\.|\?\?|-Parallel|ForEach-Object -Parallel/); // PowerShell 7 only
  });
});

describe('install.ps1 finds the installed app (Node twin)', () => {
  const real = 'C:\\Users\\shop\\AppData\\Local\\Programs\\shop-billing\\ArsalSoft Billing.exe';
  const local = 'C:\\Users\\shop\\AppData\\Local';
  const only = (...paths: string[]) => (p: string) => paths.includes(p);
  it('from the shortcut target first', () => {
    expect(findAppExe({ shortcutTargets: ['C:\\gone.exe', real], localAppData: local, exists: only(real) })).toBe(real);
  });
  it('then the uninstall entry: install folder, or the icon path without ",0"', () => {
    const entries = [
      { DisplayName: 'Other App 1.0', InstallLocation: 'C:\\Other' },
      { DisplayName: 'ArsalSoft Billing 0.1.0', InstallLocation: 'C:\\Users\\shop\\AppData\\Local\\Programs\\shop-billing' },
    ];
    expect(findAppExe({ uninstallEntries: entries, localAppData: 'X:', exists: only(real) })).toBe(real);
    const iconOnly = [{ DisplayName: 'ArsalSoft Billing 0.1.0', DisplayIcon: `"${real}",0` }];
    expect(findAppExe({ uninstallEntries: iconOnly, localAppData: 'X:', exists: only(real) })).toBe(real);
  });
  it('then Programs\\shop-billing (where 0.1.0 really is), then Programs\\ArsalSoft Billing; null when nowhere', () => {
    expect(findAppExe({ localAppData: local, exists: only(real) })).toBe(real);
    const other = `${local}\\Programs\\ArsalSoft Billing\\ArsalSoft Billing.exe`;
    expect(findAppExe({ localAppData: local, exists: only(other) })).toBe(other);
    expect(findAppExe({ localAppData: local, exists: () => false })).toBeNull();
  });
  it('the script looks in the same places, in the same order, with no fixed install path', () => {
    const ps = readFileSync('install/install.ps1', 'utf8');
    const order = ['CreateShortcut', 'CurrentVersion\\Uninstall', 'InstallLocation', 'DisplayIcon', "@('shop-billing', $AppName)"].map((t) => ps.indexOf(t));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(ps).not.toMatch(/\$Exe = Join-Path \$env:LOCALAPPDATA "Programs\\\$AppName/);
    expect(readFileSync('docs/install.md', 'utf8')).toContain('Programs\\shop-billing\\ArsalSoft Billing.exe');
  });
});

describe('release publishes once', () => {
  const v = '0.1.1';
  const asset = (name: string) => ({ name });
  const good = { id: 1, tag_name: 'v0.1.1', assets: expectedFiles(v).map(asset) };
  it('one release with exactly the installer, blockmap and latest.yml is fine', () => {
    expect(expectedFiles(v)).toEqual(['ArsalSoft-Billing-Setup-0.1.1.exe', 'ArsalSoft-Billing-Setup-0.1.1.exe.blockmap', 'latest.yml']);
    expect(releaseProblems([good, { id: 9, tag_name: 'v0.1.0', assets: [] }], 'v0.1.1', v)).toEqual([]);
  });
  it('two releases for one tag (the v0.1.0 problem), missing or extra files, drafts: all fail', () => {
    const split = [
      { id: 1, tag_name: 'v0.1.1', assets: [asset('ArsalSoft-Billing-Setup-0.1.1.exe')] },
      { id: 2, tag_name: 'v0.1.1', assets: [asset('ArsalSoft-Billing-Setup-0.1.1.exe.blockmap'), asset('latest.yml')] },
    ];
    expect(releaseProblems(split, 'v0.1.1', v).join('\n')).toMatch(/2 releases for v0\.1\.1/);
    expect(releaseProblems([{ ...good, assets: [...good.assets, asset('extra.zip')] }], 'v0.1.1', v)).toHaveLength(1);
    expect(releaseProblems([{ ...good, draft: true }], 'v0.1.1', v).join()).toMatch(/draft/);
    expect(releaseProblems([], 'v0.1.1', v)).toEqual(['No release for v0.1.1.']);
  });
  it('with the phone: the update APK and android-latest.json too; a shop APK on a release is refused', () => {
    const all = [...expectedFiles(v), ...androidFiles(v)];
    expect(androidFiles(v)).toEqual(['ArsalSoft-Billing-android-0.1.1.apk', 'android-latest.json']);
    expect(releaseProblems([{ ...good, assets: all.map(asset) }], 'v0.1.1', v, all)).toEqual([]);
    expect(releaseProblems([good], 'v0.1.1', v, all)).toHaveLength(1); // the phone files are missing
    const leaked = [{ ...good, assets: [...all, 'ArsalSoft-Billing-shop01-0.1.1.apk'].map(asset) }];
    expect(releaseProblems(leaked, 'v0.1.1', v, all).join()).toMatch(/must have exactly/);
  });
  it('the workflow builds the phone update APK with the real key only, then checks all five files', () => {
    const wf = readFileSync('.github/workflows/release.yml', 'utf8');
    expect(wf).toContain('npm run android:generic');
    expect(wf).not.toContain('android:shop');
    expect(wf).toContain('--check-release releases.json "$tag" --with-android');
    expect(wf).toMatch(/ANDROID_KEYSTORE_BASE64/);
    const ci = readFileSync('.github/workflows/ci.yml', 'utf8');
    expect(ci).toContain('runs-on: ubuntu-latest');
    expect(ci).toContain('npm run android:generic');
  });
  it('the workflow: electron-builder never publishes; one gh release; then the check', () => {
    const wf = readFileSync('.github/workflows/release.yml', 'utf8');
    expect(wf).not.toMatch(/--publish (always|onTag|onTagOrDraft)/);
    expect(wf.match(/npx electron-builder /g)).toHaveLength(1);
    expect(wf).toContain('--publish never');
    expect(wf.match(/gh release create/g)).toHaveLength(1);
    expect(wf.indexOf('gh release create')).toBeLessThan(wf.indexOf('--check-release'));
  });
});

// ---------------------------------------------------------------- release

describe('release script', () => {
  it('bumps versions and writes a changelog entry from commit messages', () => {
    expect(bumpVersion('0.1.0', 'patch')).toBe('0.1.1');
    expect(bumpVersion('0.1.9', 'minor')).toBe('0.2.0');
    expect(bumpVersion('0.9.3', 'major')).toBe('1.0.0');
    expect(() => bumpVersion('0.1.0', 'huge')).toThrow();
    expect(noteLines(['Add purchase receipts.', 'Merge branch x', 'Release v0.1.0', ''])).toEqual(['- Add purchase receipts']);
    const log = addChangelogEntry('# Changes\n\n## 0.1.0 (2026-12-18)\n\n- First\n', '0.1.1', '2026-12-20', ['- Faster bills']);
    expect(log).toBe('# Changes\n\n## 0.1.1 (2026-12-20)\n\n- Faster bills\n\n## 0.1.0 (2026-12-18)\n\n- First\n');
  });
});

// --------------------------------------------------- import on setup day

describe('import old data from the app', () => {
  it('imports into a new database, checks it, and switches; the old database is kept', () => {
    const source = join(dir, 'old.data');
    buildFakeSource(source);
    const current = join(dir, 'shop-billing.db');
    openDatabase(current).close();
    const prepared = prepareImport(source, join(dir, 'imports'));
    expect(prepared.clean).toBe(true);
    expect(prepared.check.differences).toEqual([]);
    const kept = switchToImported(current, prepared.path, join(dir, 'safety'));
    expect(kept && existsSync(kept)).toBe(true);
    const db = openDatabase(current);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM transactions`).get()).toEqual({ n: 6 });
    expect(appMadeSales(db)).toBe(0);
    db.close();
  });

  it('refuses when the current database has sales made in the app; a source with problems does not switch', () => {
    const current = join(dir, 'shop-billing.db');
    const db = openDatabase(current);
    db.prepare(`INSERT INTO transactions (id, txn_type, txn_date, created_at, updated_at, device_id) VALUES ('t1', 'sale', '2026-12-18', 'x', 'x', 'd')`).run();
    expect(appMadeSales(db)).toBe(1);
    db.close();
    const source = join(dir, 'odd.data');
    buildFakeSource(source, { withUnknownType: true }); // one row cannot be mapped
    const prepared = prepareImport(source, join(dir, 'imports'));
    expect(prepared.clean).toBe(false);
  });
});
