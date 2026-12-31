// Builds the phone app (Android APK). Two kinds:
//
//   npm run android:shop -- --pass <shop>-phone-pass.json
//       The shop APK: ArsalSoft-Billing-<shop>-<version>.apk, with the phone pass inside.
//       Made on ArsalSoft's computer only, sent to the shop only. NEVER published.
//       With --from <update APK>: no build at all. Takes the release's update APK (same key), adds
//       the pass and signs it again: the pass and the key never leave this computer.
//   npm run android:generic
//       The update APK: ArsalSoft-Billing-android-<version>.apk + android-latest.json, no shop
//       data. Published with each GitHub release (the release workflow); installs over a shop APK.
//
// Signing: ARSALSOFT_ANDROID_KEYSTORE / _STORE_PASSWORD / _KEY_ALIAS / _KEY_PASSWORD (a keystore
// outside the repo). Without them the APK is signed with the throwaway debug key: for tests only.
// Output: dist-android/ (not in git). Needs JDK 21 and the Android SDK. Run with tsx (npm scripts do).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parsePhonePass, phonePassText } from '../src/shared/phone-pass.ts';

const ROOT = join(import.meta.dirname, '..');
const ANDROID = join(ROOT, 'android');
const PASS_ASSET = join(ANDROID, 'app/src/main/assets/shop-pass.json');
const OUT = join(ROOT, 'dist-android');

/** Names of everything a published (generic) APK must not contain. */
export const NOT_IN_UPDATE_APK = [/(^|\/)shop-pass\.json$/i, /phone-pass/i];

export const shopApkName = (shopId, version) => `ArsalSoft-Billing-${shopId}-${version}.apk`;
export const updateApkName = (version) => `ArsalSoft-Billing-android-${version}.apk`;

/** android-latest.json for the update APK. */
export function latestJson(version, apkBytes, notes = null) {
  return {
    version,
    file: updateApkName(version),
    sha512: createHash('sha512').update(apkBytes).digest('base64'),
    size: apkBytes.length,
    notes,
  };
}

function toolEnv() {
  const env = { ...process.env };
  // this Mac's Homebrew installs, when nothing else is set
  const brewJdk = '/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home';
  const brewSdk = '/opt/homebrew/share/android-commandlinetools';
  if (!env.JAVA_HOME && existsSync(brewJdk)) env.JAVA_HOME = brewJdk;
  if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT && existsSync(brewSdk)) env.ANDROID_HOME = brewSdk;
  if (!env.JAVA_HOME && !hasJava()) throw new Error('JDK 21 not found: set JAVA_HOME.');
  if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) throw new Error('Android SDK not found: set ANDROID_HOME.');
  return env;
}

function hasJava() {
  try {
    execFileSync('java', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });

/** The entries of an APK (a zip). */
function apkEntries(apk) {
  return execFileSync('unzip', ['-Z1', apk], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean);
}

/** A program of the SDK's newest build-tools, null when it is not there. */
function buildTool(name, env) {
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
  const tools = join(sdk, 'build-tools');
  const versions = existsSync(tools) ? execFileSync('ls', [tools], { encoding: 'utf8' }).split('\n').filter(Boolean).sort() : [];
  const path = versions.length ? join(tools, versions.at(-1), name) : null;
  return path && existsSync(path) ? path : null;
}

/** Who signed the APK (SHA-256 of the certificate), from the SDK's apksigner. */
function signer(apk, env) {
  const apksigner = buildTool(process.platform === 'win32' ? 'apksigner.bat' : 'apksigner', env);
  if (!apksigner) return 'unknown (apksigner not found)';
  const out = execFileSync(apksigner, ['verify', '--print-certs', apk], { encoding: 'utf8', env });
  return /certificate SHA-256 digest: ([0-9a-f]+)/.exec(out)?.[1] ?? 'unknown';
}

/** The update APK must carry no pass and no secret (the desktop's pack guard checks its text). */
async function checkUpdateApk(apk) {
  const entries = apkEntries(apk);
  const bad = entries.filter((e) => NOT_IN_UPDATE_APK.some((re) => re.test(e)));
  const { findForbidden } = await import(pathToFileURL(join(ROOT, 'scripts/pack-guard.cjs')).href);
  const texty = entries.filter((e) => e.startsWith('assets/') && /\.(js|json|html|css|txt|map)$/i.test(e));
  const problems = findForbidden(
    texty.map((path) => ({ path, size: 0, read: () => execFileSync('unzip', ['-p', apk, path], { maxBuffer: 64 * 1024 * 1024 }) })),
  );
  return [...bad.map((b) => `${b}: a phone pass in the update APK`), ...problems];
}

/** The shop APK out of a finished update APK: the same app plus the shop's pass, signed again with the same key. */
export function shopFromUpdate({ from, passFile }) {
  const env = toolEnv();
  if (!env.ARSALSOFT_ANDROID_KEYSTORE) throw new Error('Set ARSALSOFT_ANDROID_KEYSTORE and its passwords first.');
  if (!existsSync(from)) throw new Error(`No such APK: ${from}`);
  if (!passFile || !existsSync(passFile)) throw new Error('Give the phone pass: --pass <file>');
  const r = parsePhonePass(readFileSync(passFile, 'utf8'));
  if (!r.ok) throw new Error(`The phone pass cannot be used: ${r.error}`);
  const version = /ArsalSoft-Billing-android-(\d+\.\d+\.\d+)\.apk$/.exec(from)?.[1];
  if (!version) throw new Error('Give the update APK of a release (ArsalSoft-Billing-android-<version>.apk).');
  const before = signer(from, env);
  const [zipalign, apksigner] = [buildTool('zipalign', env), buildTool('apksigner', env)];
  if (!zipalign || !apksigner) throw new Error('zipalign or apksigner not found in the Android SDK.');
  const dir = mkdtempSync(join(tmpdir(), 'shop-apk-'));
  try {
    const apk = join(dir, 'app.apk');
    copyFileSync(from, apk);
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets/shop-pass.json'), phonePassText(r.pass), { mode: 0o600 });
    execFileSync('zip', ['-q', '-X', apk, 'assets/shop-pass.json'], { cwd: dir });
    execFileSync(zipalign, ['-P', '16', '4', apk, join(dir, 'aligned.apk')]);
    mkdirSync(OUT, { recursive: true });
    const dest = join(OUT, shopApkName(r.pass.shopId, version));
    execFileSync(apksigner, [
      'sign', '--ks', env.ARSALSOFT_ANDROID_KEYSTORE, '--ks-key-alias', env.ARSALSOFT_ANDROID_KEY_ALIAS,
      '--ks-pass', 'env:ARSALSOFT_ANDROID_STORE_PASSWORD', '--key-pass', 'env:ARSALSOFT_ANDROID_KEY_PASSWORD',
      '--v1-signing-enabled', 'false', '--v4-signing-enabled', 'false', '--out', dest, join(dir, 'aligned.apk'),
    ], { env, stdio: ['ignore', 'inherit', 'inherit'] });
    if (signer(dest, env) !== before) {
      rmSync(dest, { force: true });
      throw new Error('The update APK was signed with another key: a phone would refuse it.');
    }
    if (!apkEntries(dest).includes('assets/shop-pass.json')) throw new Error('The shop APK has no phone pass inside.');
    console.log(`Made ${dest} from ${from}\nSigned by certificate SHA-256 ${before}`);
    console.log('This APK holds the shop\'s phone pass: send it only to that shop. Never publish it.');
    return dest;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function build({ kind, passFile }) {
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  const env = toolEnv();
  let shopId = null;
  let passText = null;
  if (kind === 'shop') {
    if (!passFile || !existsSync(passFile)) throw new Error('Give the phone pass: npm run android:shop -- --pass <file>');
    const r = parsePhonePass(readFileSync(passFile, 'utf8'));
    if (!r.ok) throw new Error(`The phone pass cannot be used: ${r.error}`);
    shopId = r.pass.shopId;
    passText = phonePassText(r.pass);
  }
  const realKey = !!env.ARSALSOFT_ANDROID_KEYSTORE;

  // 1. the web part, then into the Android project
  run('npx', ['vite', 'build', '-c', 'vite.phone.config.ts', '--logLevel', 'warn'], { env: { ...env, VITE_CONFIG_NATIVE_IGNORE_WARNING: 'true' } });
  run('npx', ['cap', 'sync', 'android'], { env });

  // 2. the pass: in the shop APK only, and removed again right after the build
  rmSync(PASS_ASSET, { force: true });
  if (passText) {
    mkdirSync(join(PASS_ASSET, '..'), { recursive: true });
    writeFileSync(PASS_ASSET, passText, { mode: 0o600 });
  }
  const built = join(ANDROID, 'app/build/outputs/apk/release/app-release.apk');
  try {
    // clean first: Gradle's own copies of the assets must not carry an earlier shop's pass
    run(process.platform === 'win32' ? 'gradlew.bat' : './gradlew', ['--quiet', 'clean', 'assembleRelease'], { cwd: ANDROID, env });
    mkdirSync(OUT, { recursive: true });
    const name = kind === 'shop' ? shopApkName(shopId, version) : updateApkName(version);
    const dest = join(OUT, name);
    copyFileSync(built, dest);

    const entries = apkEntries(dest);
    if (kind === 'shop' && !entries.includes('assets/shop-pass.json')) throw new Error('The shop APK has no phone pass inside.');
    if (kind === 'generic') {
      const problems = await checkUpdateApk(dest);
      if (problems.length) {
        rmSync(dest, { force: true });
        throw new Error(`The update APK is not clean:\n  ${problems.join('\n  ')}`);
      }
      const notes = env.ARSALSOFT_RELEASE_NOTES && existsSync(env.ARSALSOFT_RELEASE_NOTES) ? readFileSync(env.ARSALSOFT_RELEASE_NOTES, 'utf8').trim() || null : null;
      writeFileSync(join(OUT, 'android-latest.json'), `${JSON.stringify(latestJson(version, readFileSync(dest), notes), null, 2)}\n`);
    }
    const mb = (statSync(dest).size / 1024 / 1024).toFixed(1);
    console.log(`\nBuilt ${dest} (${mb} MB)`);
    console.log(`Signed by certificate SHA-256 ${signer(dest, env)}`);
    if (!realKey) console.log('WARNING: signed with the throwaway DEBUG key. For tests only: never give this to a shop.');
    if (kind === 'shop') console.log('This APK holds the shop\'s phone pass: send it only to that shop. Never publish it.');
    return dest;
  } finally {
    rmSync(PASS_ASSET, { force: true });
    // Gradle's copies of the shop's assets (with the pass) do not stay on disk
    if (kind === 'shop') rmSync(join(ANDROID, 'app/build'), { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [kind, ...rest] = process.argv.slice(2);
  const at = rest.indexOf('--pass');
  const passFile = at >= 0 ? rest[at + 1] : null;
  if (kind !== 'shop' && kind !== 'generic') {
    console.error('Usage: npx tsx scripts/android-build.mjs shop --pass <file> | generic');
    process.exit(2);
  }
  const fromAt = rest.indexOf('--from');
  const from = fromAt >= 0 ? rest[fromAt + 1] : null;
  const job = from && kind === 'shop' ? async () => shopFromUpdate({ from, passFile }) : () => build({ kind, passFile });
  job().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
