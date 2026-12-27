import { describe, expect, it } from 'vitest';
import nextConfig from '../../next.config.mjs';

describe('/dashboard', () => {
  it('is a permanent redirect to the markets list, answered before any page renders', async () => {
    const rules = await nextConfig("").redirects!();
    expect(rules).toContainEqual({ source: '/dashboard', destination: '/markets', permanent: true });
  });
});
