// Usage: npm run import:verify -- <path to source data file> <path to imported database>
import { resolve } from 'node:path';
import { formatVerify, verifyImport } from './verify';

const [source, target] = process.argv.slice(2);
if (!source || !target) {
  console.error('Usage: npm run import:verify -- <source data file> <imported database file>');
  process.exit(2);
}
try {
  const result = verifyImport(resolve(source), resolve(target));
  console.log(formatVerify(result));
  if (result.differences.length > 0) process.exitCode = 1;
} catch (err) {
  console.error(`Check failed: ${(err as Error).message}`);
  process.exit(1);
}
