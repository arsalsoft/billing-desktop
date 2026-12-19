import { getDefaultAutoSelectFamilyAttemptTimeout, setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { ADDRESS_ATTEMPT_MS, tuneNetwork } from '../src/main/network';

describe('internet calls on slow links', () => {
  const before = getDefaultAutoSelectFamilyAttemptTimeout();
  afterEach(() => setDefaultAutoSelectFamilyAttemptTimeout(before));

  it('gives each server address 2.5 s, so a slow hotspot with broken IPv6 still reaches Google', () => {
    tuneNetwork();
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBe(ADDRESS_ATTEMPT_MS);
    expect(ADDRESS_ATTEMPT_MS).toBeGreaterThanOrEqual(2000);
  });

  it('is set when the app starts, before any sign-in or sync', () => {
    const main = readFileSync('src/main/index.ts', 'utf8');
    expect(main).toMatch(/^tuneNetwork\(\);$/m);
  });
});
