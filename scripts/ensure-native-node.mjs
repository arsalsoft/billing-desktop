// Makes sure the better-sqlite3 native module is built for plain Node
// (tests and command-line scripts). `npm run dev` rebuilds it for Electron.
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
try {
  const Database = require('better-sqlite3');
  new Database(':memory:').close();
} catch (err) {
  if (!/NODE_MODULE_VERSION|was compiled against/.test(String(err))) throw err;
  console.log('Rebuilding better-sqlite3 for Node...');
  execSync('npm rebuild better-sqlite3', { stdio: 'inherit' });
}
