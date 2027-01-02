import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { serviceWarnings, settingProblems } from '../../scripts/check-settings.mjs';
import { codeState } from '../../scripts/trial-site.mjs';

type Env = Record<string, string | undefined>;
const code = codeState(readFileSync('src/lib/networks.ts', 'utf8'));
const SECRET = 'site-secret-that-nobody-may-ever-see-0001';
/** A site like the public one: built for testnet, with mainnet open next to it. */
const good: Env = {
  NEXT_PUBLIC_ARC_NETWORK: 'testnet', NEXT_PUBLIC_ARC_CHAIN_ID: '5042002', EXCHANGE_URL: 'https://exchange.example', EXCHANGE_SITE_SECRET: SECRET,
  DATABASE_URL: 'postgres://u:pw-one@ep-one-pooler.neon.example/db', DATABASE_URL_MAINNET: 'postgres://u:pw-two@ep-two.neon.example/db',
  ARC_RPC_URL: 'https://node.example/key-of-the-node', ACCOUNT_SESSION_SECRET: 'x'.repeat(32), NEXT_PUBLIC_ARCSIGNAL_CONTRACT_ADDRESS: `0x${'1'.repeat(40)}`,
};
const problems = (change: Env) => settingProblems({ ...good, ...change }, code) as string[];

describe('the settings of a public build', () => {
  it('accepts a complete site', () => {
    expect(code).toMatchObject({ status: 'live', exchange: expect.stringMatching(/^0x/) });
    expect(problems({})).toEqual([]);
  });

  it.each<[string, Env]>([
    ['EXCHANGE_URL', { EXCHANGE_URL: '' }], ['EXCHANGE_URL', { EXCHANGE_URL: 'http://exchange.example' }], ['EXCHANGE_URL', { EXCHANGE_URL: 'https://exchange.example/v1' }],
    ['EXCHANGE_SITE_SECRET', { EXCHANGE_SITE_SECRET: 'short' }], ['DATABASE_URL_MAINNET', { DATABASE_URL_MAINNET: undefined }], ['DATABASE_URL_MAINNET', { DATABASE_URL_MAINNET: 'https://x.example' }],
    ['DATABASE_URL', { DATABASE_URL: undefined }], ['NEXT_PUBLIC_ARC_CHAIN_ID', { NEXT_PUBLIC_ARC_CHAIN_ID: '5042' }], ['NEXT_PUBLIC_ARC_NETWORK', { NEXT_PUBLIC_ARC_NETWORK: 'main' }],
    ['NEXT_PUBLIC_ARCSIGNAL_CONTRACT_ADDRESS', { NEXT_PUBLIC_ARCSIGNAL_CONTRACT_ADDRESS: '0x12' }], ['ARC_RPC_URL', { ARC_RPC_URL: 'http://node.example' }], ['ACCOUNT_SESSION_SECRET', { ACCOUNT_SESSION_SECRET: 'x' }],
  ])('names %s when it is wrong: %o', (name, change) => {
    expect(problems(change).some((p) => p.startsWith(name))).toBe(true);
  });

  it('refuses one database for both networks, also by its other address', () => {
    expect(problems({ DATABASE_URL_MAINNET: 'postgres://other:pw@ep-one.neon.example/db' })).toEqual([expect.stringContaining('same database')]);
  });

  it('refuses a secret in a setting that every visitor gets', () => {
    for (const secret of [`0x${'a'.repeat(64)}`, 'xai-abc', 'postgres://u:p@h/d']) expect(problems({ NEXT_PUBLIC_NOTE: secret })).toEqual([expect.stringMatching(/^NEXT_PUBLIC_NOTE holds a secret/)]);
  });

  it('a database driver that refuses an address at once is a warning, without the address', async () => {
    const query = () => { throw new Error('cannot read postgres://user:hidden@bad host/db'); };
    const said = await serviceWarnings({ DATABASE_URL_MAINNET: 'postgres://user:hidden@bad host/db' }, code, { query });
    expect(said).toEqual(['The database of DATABASE_URL_MAINNET does not answer.']);
  });

  it('never shows a value', async () => {
    const wrong = { ...good, EXCHANGE_URL: 'http://hidden.example', DATABASE_URL_MAINNET: 'mysql://hidden', ARC_RPC_URL: 'http://hidden', NEXT_PUBLIC_NOTE: `0x${'a'.repeat(64)}`, EXCHANGE_SITE_SECRET: 'hidden' };
    const ask = vi.fn().mockRejectedValue(new Error('connect to hidden.example failed'));
    const said = [...settingProblems(wrong, code), ...(await serviceWarnings(wrong, code, { ask, query: async () => { throw new Error('hidden'); } }))].join('\n');
    expect(said.split('\n').length).toBeGreaterThan(6);
    expect(said).not.toMatch(/hidden|aaaa/);
  });
});

describe('whether the others answer', () => {
  const answers = (chain: number, exchange: unknown = { chainId: 5042, exchange: code.exchange, tradingWallets: null, marketRequests: true }) =>
    vi.fn(async (url: string, options: { body?: string }) => Response.json(options.body ? { result: `0x${chain.toString(16)}` } : exchange, { headers: { 'x-url': url } }));

  it('says nothing when all is well, and shows the secret to the exchange server only', async () => {
    const ask = answers(5042002);
    expect(await serviceWarnings(good, code, { ask, query: async () => [] })).toEqual([]);
    for (const [url, options] of ask.mock.calls) expect(JSON.stringify(options).includes(SECRET)).toBe(url.startsWith('https://exchange.example/'));
  });

  it('warns about a node of another chain and a server of another exchange', async () => {
    const said = await serviceWarnings(good, code, { ask: answers(1, { chainId: 5042, exchange: `0x${'9'.repeat(40)}` }) });
    expect(said).toEqual([expect.stringContaining('ARC_RPC_URL'), expect.stringContaining('another exchange')]);
  });
});
