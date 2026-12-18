// npm run license:make -- --private <private.pem> --shop-id shop01 --shop-name "Shop name"
//                         --machine 7F3A-91C2-0B5E-44D8 [--expires 2027-12-31] [--features a,b]
// Prints the activation key (one line) on stdout.
import { readFileSync } from 'node:fs';
import { parseArgs } from './args.mjs';
import { makeLicense } from './lib.mjs';

const { flags } = parseArgs(process.argv.slice(2));
const need = ['private', 'shop-id', 'shop-name', 'machine'];
const missing = need.filter((n) => typeof flags[n] !== 'string');
if (missing.length) {
  console.error(`Missing: ${missing.map((m) => '--' + m).join(', ')}`);
  console.error('Usage: npm run license:make -- --private <private.pem> --shop-id shop01 --shop-name "Shop name" --machine XXXX-XXXX-XXXX-XXXX [--expires YYYY-MM-DD]');
  process.exit(2);
}
try {
  const key = makeLicense({
    privatePem: readFileSync(flags.private, 'utf8'),
    shopId: flags['shop-id'],
    shopName: flags['shop-name'],
    machine: flags.machine,
    expires: typeof flags.expires === 'string' ? flags.expires : null,
    features: typeof flags.features === 'string' ? flags.features.split(',').map((f) => f.trim()).filter(Boolean) : [],
  });
  console.log(key);
} catch (err) {
  console.error(`Could not make the key: ${err.message}`);
  process.exit(1);
}
