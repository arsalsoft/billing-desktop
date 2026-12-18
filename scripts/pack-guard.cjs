// Build check (electron-builder afterPack): fails the build if the packed app contains a
// Google client file, a key, an .env file, a database or shop data. Also used by tests.
const fs = require('node:fs');
const path = require('node:path');

/** File names that must never be in the app. */
const FORBIDDEN_NAMES = [
  /(^|\/)google-client[^/]*\.json$/i,
  /(^|\/)google-token\.bin$/i,
  /(^|\/)\.env(\.[^/]*)?$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.(db|db-wal|db-shm|sqlite|vyp|vyb)$/i,
  /(^|\/)activation\.key$/i,
  /(^|\/)license-state\.json$/i,
];

/** Text that gives away a secret. */
const FORBIDDEN_TEXT = [
  { re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/, what: 'a private key' },
  { re: /"client_secret"\s*:\s*"[^"]{6,}"/, what: 'a Google client secret' },
  { re: /GOCSPX-[A-Za-z0-9_-]{10,}/, what: 'a Google client secret' },
  { re: /\bya29\.[A-Za-z0-9_-]{20,}/, what: 'a Google access token' },
  { re: /\b1\/\/0[A-Za-z0-9_-]{30,}/, what: 'a Google refresh token' },
];

const TEXT_EXT = /\.(js|cjs|mjs|json|txt|md|yml|yaml|html|css|ts|map|env|cfg|ini|xml)$/i;
const MAX_TEXT = 4 * 1024 * 1024;

/**
 * entries: [{ path, size, read: () => Buffer }]. Returns the problems found (empty = fine).
 * Third-party packages in node_modules are only checked by file name (their docs and tests
 * contain example keys).
 */
function findForbidden(entries) {
  const problems = [];
  for (const e of entries) {
    const p = e.path.replace(/\\/g, '/');
    if (FORBIDDEN_NAMES.some((re) => re.test(p))) {
      problems.push(`${p}: not allowed in the app`);
      continue;
    }
    if (/(^|\/)node_modules\//.test(p) || !TEXT_EXT.test(p) || e.size > MAX_TEXT) continue;
    const text = e.read().toString('utf8');
    for (const f of FORBIDDEN_TEXT) if (f.re.test(text)) problems.push(`${p}: contains ${f.what}`);
  }
  return problems;
}

function walkDir(root, rel = '') {
  const out = [];
  for (const name of fs.readdirSync(path.join(root, rel))) {
    const r = rel ? `${rel}/${name}` : name;
    const full = path.join(root, r);
    const st = fs.statSync(full);
    if (st.isDirectory()) out.push(...walkDir(root, r));
    else out.push({ path: r, size: st.size, read: () => fs.readFileSync(full) });
  }
  return out;
}

function asarEntries(asarPath) {
  const asar = require('@electron/asar');
  return asar
    .listPackage(asarPath, { isPack: false })
    .map((p) => p.replace(/^[\\/]/, ''))
    .filter((p) => {
      try {
        return !asar.statFile(asarPath, p).files;
      } catch {
        return false;
      }
    })
    .map((p) => {
      let size = 0;
      try {
        size = asar.statFile(asarPath, p).size ?? 0;
      } catch {
        size = 0;
      }
      return { path: `app.asar/${p}`, size, read: () => asar.extractFile(asarPath, p) };
    });
}

/** electron-builder hook: context.appOutDir holds the packed app. */
async function afterPack(context) {
  const resources = fs.existsSync(path.join(context.appOutDir, 'resources'))
    ? path.join(context.appOutDir, 'resources')
    : path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources');
  const entries = [];
  for (const e of walkDir(resources)) {
    if (e.path === 'app.asar') entries.push(...asarEntries(path.join(resources, 'app.asar')));
    else entries.push(e);
  }
  const problems = findForbidden(entries);
  if (problems.length) {
    throw new Error(`Build stopped: secrets or shop data in the app:\n  ${problems.join('\n  ')}`);
  }
  console.log(`  • pack guard: ${entries.length} files checked, nothing secret packed`);
}

module.exports = afterPack;
module.exports.default = afterPack;
module.exports.findForbidden = findForbidden;
module.exports.walkDir = walkDir;
