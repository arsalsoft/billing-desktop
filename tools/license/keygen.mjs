// npm run license:keygen -- <out-folder>
// Makes an Ed25519 key pair. Writes private.pem into <out-folder> (never inside the app folder)
// and prints the public key to paste into src/main/license/public-key.ts.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPair } from './lib.mjs';

const repoRoot = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..'));
const out = process.argv[2];
if (!out) {
  console.error('Usage: npm run license:keygen -- <folder outside the app folder>');
  process.exit(2);
}
const outDir = resolve(out);
/** Real path of the folder, or of its nearest existing parent (links resolved), before creating anything. */
function realOrParent(p) {
  let cur = p;
  const tail = [];
  while (!existsSync(cur)) {
    tail.unshift(basename(cur));
    const up = dirname(cur);
    if (up === cur) break;
    cur = up;
  }
  return join(realpathSync(cur), ...tail);
}
const inside = (p) => p === repoRoot || p.startsWith(repoRoot + sep);
if (inside(realOrParent(outDir))) {
  console.error(`Refusing: ${outDir} is inside the app folder. Keep the private key outside it (and backed up safely).`);
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const real = realpathSync(outDir);
if (inside(real)) {
  console.error(`Refusing: ${real} is inside the app folder. Keep the private key outside it (and backed up safely).`);
  process.exit(1);
}
const file = join(real, 'private.pem');
if (existsSync(file)) {
  console.error(`Refusing: ${file} already exists. Use another folder; never overwrite a private key.`);
  process.exit(1);
}
const { privatePem, publicPem } = generateKeyPair();
writeFileSync(file, privatePem, { mode: 0o600 });
console.log(`Private key written to ${file}`);
console.log('Keep it secret and backed up. Anyone with it can make activation keys.\n');
console.log('Public key: paste this into src/main/license/public-key.ts (PUBLIC_KEY_PEM), and set PUBLIC_KEY_IS_TEST = false:\n');
console.log(publicPem);
