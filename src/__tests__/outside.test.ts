import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askOutside } from '@/lib/outside';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('asking a server that is not ours', () => {
  it('gives up after a moment', async () => {
    vi.stubGlobal('fetch', (_: string, init: RequestInit) => new Promise((__, no) => { init.signal!.addEventListener('abort', () => no(init.signal!.reason)); }));
    await expect(askOutside('https://slow.example', {}, 20)).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('follows no redirect, whatever the caller says, because the key is for one host', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await askOutside('https://api.example', { headers: { 'x-key': 'k' }, redirect: 'follow' });
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: 'error', headers: { 'x-key': 'k' } });
  });

  it('no request with one of our keys can be sent on to another host', () => {
    const files = (readdirSync('src', { recursive: true }) as string[]).map((f) => `src/${f.replace(/\\/g, '/')}`).filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__'));
    let keyed = 0;
    for (const file of files) {
      const code = readFileSync(file, 'utf8');
      // The call and what it is given, up to the end of the statement.
      for (const [call] of code.matchAll(/\b(?:fetch|doFetch)\([\s\S]*?\n? *\}\);/g)) {
        if (!/Bearer|getHeaders\(\)|api-?key|apiKey/i.test(call)) continue;
        keyed += 1;
        expect(call, file).toContain("redirect: 'error'");
      }
    }
    expect(keyed).toBeGreaterThanOrEqual(4);
  });
});
