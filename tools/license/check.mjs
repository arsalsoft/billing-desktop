// npm run license:check -- <key> [--machine XXXX-XXXX-XXXX-XXXX] [--public public.pem]
// Shows what is inside a key and whether it is valid. Without --public it uses the public key
// in src/main/license/public-key.ts.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './args.mjs';
import { inspectLicense } from './lib.mjs';

const { flags, rest } = parseArgs(process.argv.slice(2));
const key = rest[0];
if (!key) {
  console.error('Usage: npm run license:check -- <key> [--machine XXXX-XXXX-XXXX-XXXX] [--public public.pem]');
  process.exit(2);
}
let publicPem;
if (typeof flags.public === 'string') publicPem = readFileSync(flags.public, 'utf8');
else {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const src = readFileSync(join(repoRoot, 'src/main/license/public-key.ts'), 'utf8');
  publicPem = /-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/.exec(src)?.[0];
}
const r = inspectLicense(key, { publicPem, machine: typeof flags.machine === 'string' ? flags.machine : undefined });
if (!r.ok) {
  console.log(`Not valid: ${r.problem}`);
  process.exit(1);
}
const p = r.payload;
console.log(`License id : ${p.licenseId}`);
console.log(`Shop       : ${p.shopName} (${p.shopId})`);
console.log(`Machine    : ${p.machineCode}`);
console.log(`Issued     : ${p.issuedAt}`);
console.log(`Expires    : ${p.expiresAt ?? 'never'}${r.expired ? ' (EXPIRED)' : ''}`);
console.log(`Features   : ${p.features?.length ? p.features.join(', ') : 'none'}`);
console.log(`Signature  : ${r.signatureValid === null ? 'not checked (no public key)' : r.signatureValid ? 'valid' : 'NOT VALID'}`);
if (r.machineMatches !== null) console.log(`This machine: ${r.machineMatches ? 'matches' : 'DOES NOT MATCH'}`);
const good = r.signatureValid !== false && r.machineMatches !== false && !r.expired;
console.log(good ? 'Result     : OK' : 'Result     : NOT VALID');
process.exit(good ? 0 : 1);
