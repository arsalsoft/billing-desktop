// Helpers for scripts/release.mjs (kept apart so tests can use them).

/** 0.1.0 + 'patch' -> 0.1.1; 'minor' -> 0.2.0; 'major' -> 1.0.0 */
export function bumpVersion(version, kind) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!m) throw new Error(`Not a version: ${version}`);
  let [maj, min, pat] = m.slice(1).map(Number);
  if (kind === 'patch') pat++;
  else if (kind === 'minor') {
    min++;
    pat = 0;
  } else if (kind === 'major') {
    maj++;
    min = 0;
    pat = 0;
  } else throw new Error(`Use patch, minor or major (not "${kind}")`);
  return `${maj}.${min}.${pat}`;
}

/** Commit subjects worth telling a shop owner (no merges, no release commits). */
export function noteLines(subjects) {
  return subjects
    .map((s) => s.trim())
    .filter((s) => s && !/^Merge /.test(s) && !/^Release v\d/.test(s))
    .map((s) => `- ${s.replace(/\.$/, '')}`);
}

/** A new CHANGELOG section put on top (under the title). */
export function addChangelogEntry(changelog, version, date, lines) {
  const entry = `## ${version} (${date})\n\n${lines.length ? lines.join('\n') : '- Small fixes'}\n`;
  const title = '# Changes\n';
  const body = changelog.startsWith(title) ? changelog.slice(title.length).replace(/^\n+/, '') : changelog;
  return `${title}\n${entry}\n${body}`.replace(/\n{3,}/g, '\n\n');
}
