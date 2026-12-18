// Usage: npm run import:legacy -- <path to source data file> <path to new database>
import { resolve } from 'node:path';
import { formatSummary, importLegacy } from './import-legacy';

const [source, target] = process.argv.slice(2);
if (!source || !target) {
  console.error('Usage: npm run import:legacy -- <source data file> <new database file>');
  process.exit(2);
}
try {
  const summary = importLegacy(resolve(source), resolve(target));
  console.log(formatSummary(summary));
  if (summary.unmapped.length > 0) process.exitCode = 1;
} catch (err) {
  console.error(`Import failed: ${(err as Error).message}`);
  process.exit(1);
}
