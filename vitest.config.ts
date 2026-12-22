import { defineConfig } from 'vitest/config';

// The data service, flows, queries and sync tests run twice: on the desktop's driver
// (better-sqlite3) and on the phone's (SQLite WebAssembly), so both stay the same.
const SHARED_DATA_TESTS = [
  'tests/data-service.test.ts',
  'tests/flows.test.ts',
  'tests/queries.test.ts',
  'tests/day-closing.test.ts',
  'tests/documents-money.test.ts',
  'tests/home.test.ts',
  'tests/money-back.test.ts',
  'tests/records.test.ts',
  'tests/reports.test.ts',
  'tests/smart-lists.test.ts',
  'tests/staff.test.ts',
  'tests/sync.test.ts',
  'tests/catch-up-dated-stock.test.ts',
  'tests/phone-sync.test.ts',
  'tests/item-profit.test.ts',
  'tests/batches-and-records.test.ts',
];

const common = {
  environment: 'node' as const,
  // GitHub's Windows runners are much slower than a desk computer; give each test room.
  testTimeout: 30000,
  hookTimeout: 30000,
};

export default defineConfig({
  test: {
    projects: [
      { test: { ...common, name: 'desktop', include: ['tests/**/*.test.ts'] } },
      { test: { ...common, name: 'phone-db', include: SHARED_DATA_TESTS, setupFiles: ['tests/wasm-setup.ts'] } },
    ],
  },
});
