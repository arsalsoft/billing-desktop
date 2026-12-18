// The files a release must have, and checks on them (used by .github/workflows/release.yml).
//   node scripts/release-files.mjs <dir>                                  checks the build made them
//   node scripts/release-files.mjs <dir> --list                           prints their paths
//   node scripts/release-files.mjs <dir> --check-release <releases.json> <tag>
//       checks GitHub has exactly ONE release for the tag, with exactly those three files.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** The installer, its blockmap and latest.yml for a version. */
export function expectedFiles(version) {
  const exe = `ArsalSoft-Billing-Setup-${version}.exe`;
  return [exe, `${exe}.blockmap`, 'latest.yml'];
}

/** Problems with the releases GitHub lists for a tag (empty = fine). Asset names as GitHub shows them. */
export function releaseProblems(releases, tag, version) {
  const forTag = releases.filter((r) => r.tag_name === tag);
  if (forTag.length === 0) return [`No release for ${tag}.`];
  const problems = [];
  if (forTag.length > 1) problems.push(`${forTag.length} releases for ${tag} (must be 1): ${forTag.map((r) => r.id).join(', ')}`);
  const want = expectedFiles(version).map(githubName).sort();
  for (const r of forTag) {
    const have = (r.assets ?? []).map((a) => a.name).sort();
    if (JSON.stringify(have) !== JSON.stringify(want)) problems.push(`Release ${r.id} has [${have.join(', ')}], must have exactly [${want.join(', ')}]`);
    if (r.draft) problems.push(`Release ${r.id} is a draft (apps do not see drafts).`);
    if (r.prerelease) problems.push(`Release ${r.id} is a pre-release (apps do not see those).`);
  }
  return problems;
}

/** GitHub turns spaces in asset names into dots; our names have none, so they stay. */
export const githubName = (n) => n.replace(/ /g, '.');

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [dir, flag, releasesFile, tag] = process.argv.slice(2);
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  const files = expectedFiles(version).map((f) => join(dir, f));
  if (flag === '--list') {
    console.log(files.join(' '));
  } else if (flag === '--check-release') {
    const problems = releaseProblems(JSON.parse(readFileSync(releasesFile, 'utf8')), tag, version);
    if (problems.length) {
      for (const p of problems) console.error(p);
      process.exit(1);
    }
    console.log(`Release ${tag}: one release with ${expectedFiles(version).join(', ')}.`);
  } else {
    const missing = files.filter((f) => !existsSync(f));
    if (missing.length) {
      console.error(`Missing after the build: ${missing.join(', ')}`);
      process.exit(1);
    }
    console.log(`Built: ${files.join(', ')}`);
  }
}
