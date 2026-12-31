import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('the website\'s project builds main as before, and none of the working branches', () => {
  const { git, ...rest } = JSON.parse(readFileSync('vercel.json', 'utf8'));
  // No schedule, no other build: what main has had since it went live.
  expect(rest).toEqual({ installCommand: 'npm ci' });
  // A branch that is not named here is built. A name with a star could catch main.
  expect(git).toEqual({ deploymentEnabled: { 'mainnet-trial': false, 'trial-open': false, 'public-open': false } });
});
