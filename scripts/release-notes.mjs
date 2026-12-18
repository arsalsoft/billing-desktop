// Prints the CHANGELOG.md section of the version in package.json (the GitHub Release text).
import { readFileSync } from 'node:fs';

const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const lines = readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/);
const start = lines.findIndex((l) => new RegExp(`^##\\s+v?${version.replace(/\./g, '\\.')}(\\s|$)`).test(l));
if (start < 0) {
  console.log(`Version ${version}`);
} else {
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  console.log(lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim());
}
