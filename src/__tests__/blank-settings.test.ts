import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * `.env.example` lists settings without a value, and a copy of it is how everybody starts. A setting that is there but
 * empty means "not set": on 2026-12-26 a fresh copy of the repository could not be built because of ARC_RPC_URL=.
 */
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe('a setting that is present but empty', () => {
  it('leaves the Arc connection at its default', async () => {
    for (const [, name] of readFileSync('.env.example', 'utf8').matchAll(/^([A-Z][A-Z0-9_]+)=\s*$/gm)) vi.stubEnv(name, '');
    vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
    vi.resetModules();
    const { resolveArcRpcUrl } = await import('@/lib/arc-network');
    const { arcChain } = await import('@/lib/contracts');
    const { serverRpcUrl } = await import('@/lib/networks-server');
    expect(resolveArcRpcUrl()).toBe('https://rpc.testnet.arc.io');
    expect(serverRpcUrl('testnet')).toBe('https://rpc.testnet.arc.io');
    expect(arcChain.id).toBe(5042002);
    expect(arcChain.rpcUrls.default.http[0]).toBe('https://rpc.testnet.arc.io');
  });

  it('is never taken as a value: a fallback for a setting uses ||, not ??', () => {
    for (const file of (readdirSync('src', { recursive: true }) as string[]).map((f) => `src/${f.replace(/\\/g, '/')}`)) {
      if (!/\.tsx?$/.test(file) || file.includes('__tests__')) continue;
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/\benv\.[A-Z0-9_]+\s*\?\?\s*(?!'')/);
    }
  });
});
