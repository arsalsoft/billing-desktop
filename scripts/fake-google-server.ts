// Starts the fake Google server from the tests (no real Google) and prints its address.
// Usage: npx tsx scripts/fake-google-server.ts [delay ms per request]
// It prints the Drive folder tree it holds when it gets "tree" on stdin.
import { FakeGoogle } from '../tests/fake-google';

const fake = await new FakeGoogle().start();
fake.delayMs = Number(process.argv[2] ?? 0) || 0;
console.log(JSON.stringify({ base: fake.base }));
process.stdin.setEncoding('utf8');
process.stdin.on('data', (line: string) => {
  const cmd = line.trim();
  if (cmd === 'tree') {
    const files = [...fake.files.values()];
    const path = (f: (typeof files)[number]): string => {
      const parent = files.find((p) => p.id === f.parents[0]);
      return parent ? `${path(parent)}/${f.name}` : f.name;
    };
    const lines = files.map((f) => `${f.mimeType.endsWith('folder') ? '[folder] ' : '[sheet]  '}${path(f)}`).sort();
    const sync = files.find((f) => f.name === 'Sync');
    const rows = sync ? fake.tab(sync.id, 'changes').length - 1 : 0;
    const devices = sync ? fake.tab(sync.id, 'devices').slice(1).map((d) => `${d[1]} (${d[2]})`) : [];
    console.log(JSON.stringify({ tree: lines, changeRows: rows, devices, requests: fake.requests.length }));
  }
  if (cmd === 'stop') fake.stop().then(() => process.exit(0));
});
