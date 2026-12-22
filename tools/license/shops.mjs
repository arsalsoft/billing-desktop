// ArsalSoft's side: turn shops and computers on and off. Edits licenses/shops.json; sign it,
// then commit and push (this tool never commits or pushes). The apps read it within 10 minutes.
//   npm run shop:add -- shop01 "Shop name"
//   npm run shop:allow -- shop01 4CC0-DBD6-D47C-F5C8      /  shop:disallow
//   npm run shop:block -- shop01                          /  shop:unblock
//   npm run shop:mode -- shop01 testing                   /  live (its own data)
//   npm run shop:sign -- --private ~/arsalsoft-keys/private.pem
//   npm run shop:show [-- --public <public.pem>]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from './args.mjs';
import { EMPTY_LIST, addShop, allowDesktop, blockShop, disallowDesktop, listText, setMode, signList, unblockShop, verifyListText } from './shops-lib.mjs';

const [command, ...argv] = process.argv.slice(2);
const { flags, rest } = parseArgs(argv);
const dir = typeof flags.dir === 'string' ? flags.dir : 'licenses';
const FILE = join(dir, 'shops.json');
const SIG = `${FILE}.sig`;

const load = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { ...EMPTY_LIST });
const save = (list) => {
  writeFileSync(FILE, listText(list));
  console.log(`${FILE} changed. Not signed yet: npm run shop:sign -- --private <private.pem>`);
};
/** The app's public key (src/main/license/public-key.ts), or --public <file>. */
const publicPem = () => {
  if (typeof flags.public === 'string') return readFileSync(flags.public, 'utf8');
  const src = readFileSync('src/main/license/public-key.ts', 'utf8');
  const m = /-----BEGIN PUBLIC KEY-----[\s\S]+?-----END PUBLIC KEY-----/.exec(src);
  if (!m) throw new Error('public key not found in src/main/license/public-key.ts');
  return `${m[0]}\n`;
};

try {
  switch (command) {
    case 'add':
      save(addShop(load(), rest[0], rest[1]));
      break;
    case 'allow':
      save(allowDesktop(load(), rest[0], rest[1]));
      break;
    case 'disallow':
      save(disallowDesktop(load(), rest[0], rest[1]));
      break;
    case 'block':
      save(blockShop(load(), rest[0]));
      break;
    case 'unblock':
      save(unblockShop(load(), rest[0]));
      break;
    case 'mode':
      save(setMode(load(), rest[0], rest[1]));
      break;
    case 'sign': {
      if (typeof flags.private !== 'string') throw new Error('give the private key: --private <path to private.pem> (never inside this repo)');
      const { list, text, sig } = signList(load(), readFileSync(flags.private, 'utf8'));
      if (!verifyListText(text, sig, publicPem())) throw new Error('this private key does not match the app\u2019s public key: nothing written');
      writeFileSync(FILE, text);
      writeFileSync(SIG, sig);
      console.log(`Signed version ${list.version} (${list.updatedAt}): ${FILE} and ${SIG}.`);
      console.log('Now commit both files and push; the apps read them within 10 minutes (or at "Check again").');
      break;
    }
    case 'show': {
      const text = existsSync(FILE) ? readFileSync(FILE, 'utf8') : '';
      const list = text ? JSON.parse(text) : EMPTY_LIST;
      const signed = existsSync(SIG) && verifyListText(text, readFileSync(SIG, 'utf8'), publicPem());
      console.log(`Shop list version ${list.version}${list.updatedAt ? `, ${list.updatedAt}` : ''}: ${signed ? 'SIGNED, valid' : 'NOT SIGNED (or changed after signing): run shop:sign before pushing'}`);
      for (const [id, s] of Object.entries(list.shops)) {
        console.log(`  ${id}  ${s.status.toUpperCase().padEnd(7)}  ${(s.mode === 'testing' ? 'TESTING' : 'live').padEnd(7)}  ${s.name}`);
        console.log(`      computers: ${s.desktops.length ? s.desktops.join(', ') : '(none)'}   phones: ${Array.isArray(s.phones) ? s.phones.join(', ') : s.phones}`);
      }
      process.exitCode = signed ? 0 : 1;
      break;
    }
    default:
      console.log('Commands: add <shop> "<name>" | allow <shop> <machine code> | disallow <shop> <machine code> | block <shop> | unblock <shop> | mode <shop> testing|live | sign --private <pem> | show');
      process.exitCode = 2;
  }
} catch (err) {
  console.error(`Not done: ${err.message}`);
  process.exitCode = 1;
}
