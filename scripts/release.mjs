// npm run release -- patch|minor|major
// Bumps the version, writes a CHANGELOG.md entry from the commit messages since the last
// tag, commits "Release vX.Y.Z" and tags vX.Y.Z. It does NOT push: push main and the tag
// yourself when ready (git push origin main --follow-tags); the release workflow does the rest.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { addChangelogEntry, bumpVersion, noteLines } from './release-lib.mjs';

const kind = process.argv[2];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

if (!['patch', 'minor', 'major'].includes(kind)) {
  console.error('Usage: npm run release -- patch|minor|major');
  process.exit(2);
}
if (git('status', '--porcelain')) {
  console.error('Commit or put away your changes first (git status is not clean).');
  process.exit(1);
}
if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') {
  console.error('Releases are made from the main branch.');
  process.exit(1);
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const version = bumpVersion(pkg.version, kind);
let lastTag = '';
try {
  lastTag = git('describe', '--tags', '--abbrev=0');
} catch {
  lastTag = '';
}
const subjects = git('log', '--format=%s', ...(lastTag ? [`${lastTag}..HEAD`] : [])).split('\n');
const date = new Date().toISOString().slice(0, 10);

execFileSync('npm', ['version', version, '--no-git-tag-version'], { stdio: 'inherit' });
let changelog = '# Changes\n';
try {
  changelog = readFileSync('CHANGELOG.md', 'utf8');
} catch {
  /* new file */
}
writeFileSync('CHANGELOG.md', addChangelogEntry(changelog, version, date, noteLines(subjects)));

git('add', 'package.json', 'package-lock.json', 'CHANGELOG.md');
git('commit', '-m', `Release v${version}`);
git('tag', '-a', `v${version}`, '-m', `Version ${version}`);
console.log(`\nVersion ${version} committed and tagged v${version}. Nothing was pushed.`);
console.log('Edit CHANGELOG.md into plain words for shop owners first if needed (then amend and re-tag).');
console.log('When ready: git push origin main --follow-tags');
