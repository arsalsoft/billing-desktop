import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // GitHub's Windows runners are much slower than a desk computer; give each test room.
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
