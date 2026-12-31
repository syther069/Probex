import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MAINNET_EXCHANGE } from '@/lib/networks';
import { codeState, NO_SERVER, problems, readSettings, serverSays, siteEnv, testnetContracts } from '../../scripts/trial-site.mjs';

/** The command that starts the trial site on the owner's computer: what it needs, what it says, and what it never says. */
const SECRET = 'a-secret-of-the-trial-0123456789-abc'; const EXCHANGE = `0x${'e5'.repeat(20)}`;
const good = { EXCHANGE_URL: 'https://exchange.example', EXCHANGE_SITE_SECRET: SECRET };
const open = { status: 'live', exchange: EXCHANGE };

describe('the settings file', () => {
  it('is read line by line, with comments and quotes', () => {
    expect(readSettings(`# x\r\nEXCHANGE_URL = https://exchange.example \r\n\r\nEXCHANGE_SITE_SECRET="${SECRET}"\nEMPTY=\n`)).toEqual({ ...good, EMPTY: '' });
  });
  it('every missing or wrong setting is named, and no value ever is', () => {
    expect(problems(good, open)).toEqual([]);
    const said = (settings: Record<string, string>, code = open as { status: string | null; exchange: string | null }) => problems(settings, code).join('\n');
    // Without a server the owner can still pause, propose and look. One of the two alone is a mistake.
    expect(said({})).toBe(''); expect(said({ EXCHANGE_URL: '', EXCHANGE_SITE_SECRET: '' })).toBe('');
    expect(said({ EXCHANGE_SITE_SECRET: SECRET })).toMatch(/EXCHANGE_URL is missing/); expect(said({ EXCHANGE_URL: good.EXCHANGE_URL })).toMatch(/EXCHANGE_SITE_SECRET is missing/);
    expect(said({ ...good, EXCHANGE_URL: 'http://exchange.example' })).toMatch(/EXCHANGE_URL must start with https:\/\//);
    expect(said({ ...good, EXCHANGE_URL: 'https://exchange.example/v1' })).toMatch(/EXCHANGE_URL/);
    const short = said({ ...good, EXCHANGE_SITE_SECRET: 'hunter2-too-short' }); expect(short).toMatch(/at least 32/); expect(short).not.toContain('hunter2');
    for (const name of ['EXCHANGE_OPERATOR_KEY', 'PRIVATE_KEY', 'MY_MNEMONIC', 'EXCHANGE_DATABASE_URL']) { const s = said({ ...good, [name]: '0xdeadbeef' }); expect(s, name).toContain(name); expect(s).not.toContain('deadbeef'); }
    expect(said(good, { status: 'prelaunch', exchange: null })).toMatch(/trial-open/);
    expect(said(good, { status: 'live', exchange: null })).toMatch(/MAINNET_EXCHANGE/);
  });
});

describe('the site it starts', () => {
  const env = siteEnv(good, { setupCode: 'the-code-of-this-computer-1', port: 3105, database: 55432 });
  it('has both networks, the console on this computer, and an accounts database of its own', () => {
    expect(env).toMatchObject({
      NEXT_PUBLIC_ARC_NETWORK: 'testnet', NEXT_PUBLIC_NETWORK_SWITCH: 'true', MAINTENANCE_MODE: 'false', SITE_URL: 'http://localhost:3105', ADMIN_RP_ID: 'localhost',
      ADMIN_SETUP_CODE: 'the-code-of-this-computer-1', ...good,
    });
    expect(env.ADMIN_CONSOLE_PATH).toMatch(/^[a-z0-9-]{16,64}$/);
    // Never the accounts database, the signing keys or the jobs of the public site, also when a .env.local lies in the folder.
    expect(env.DATABASE_URL_ACCOUNTS).toBe('postgres://trial@db.localtest/accounts?port=55432');
    for (const name of ['CRON_SECRET', 'RESOLVER_PRIVATE_KEY', 'SETTLEMENT_PROPOSER_PRIVATE_KEY', 'PAUSE_GUARDIAN_PRIVATE_KEY', 'DATABASE_URL', 'EXCHANGE_LOCAL_URL', 'NEXT_PUBLIC_EXCHANGE_LOCAL']) expect((env as Record<string, string>)[name], name).toBe('');
  });
  it('knows the contracts of the testnet site, so its list is never empty by mistake', () => {
    const live = JSON.parse(readFileSync('deployments/arc-5042002-v2_1.json', 'utf8'));
    expect(testnetContracts(live)).toEqual({
      NEXT_PUBLIC_ARCSIGNAL_V2_1_FACTORY_ADDRESS: '0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2', NEXT_PUBLIC_ARCSIGNAL_V2_1_ROUTER_ADDRESS: expect.stringMatching(/^0x[0-9a-fA-F]{40}$/),
      NEXT_PUBLIC_ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK: expect.stringMatching(/^\d+$/), NEXT_PUBLIC_ENABLE_V2_1: 'true',
    });
    expect(() => testnetContracts({} as never)).toThrow();
    expect(siteEnv({ ...good, DATABASE_URL_TESTNET: 'postgres://testnet.example/db' }, { setupCode: 'x', port: 1, database: 2 })).toMatchObject({ DATABASE_URL: 'postgres://testnet.example/db' });
  });
  it('gives the browser neither the address of the server nor the secret', () => {
    const shown = Object.entries(env).filter(([name]) => name.startsWith('NEXT_PUBLIC_')).map(([, v]) => v).join(' ');
    expect(shown).not.toContain('exchange.example'); expect(shown).not.toContain(SECRET);
    expect(siteEnv({ ...good, ARC_RPC_URL: 'https://arc.example' }, { setupCode: 'x', port: 1, database: 2 }).NEXT_PUBLIC_ARC_RPC_URL_MAINNET).toBe('https://arc.example');
  });
});

describe('what the exchange server says at the start', () => {
  const health = { chainId: 5042, exchange: EXCHANGE.toUpperCase().replace('0X', '0x'), operator: EXCHANGE, historyAge: 1, marketRequests: true, tradingWallets: 3 };
  it('and that there is none yet', () => {
    expect(NO_SERVER).toMatch(/no exchange server/i); expect(NO_SERVER).toMatch(/no market.*no order/s); expect(NO_SERVER).toMatch(/pausing/);
  });
  it('in words', () => {
    expect(serverSays(200, health, EXCHANGE)).toEqual({ ok: true, text: expect.stringMatching(/answers.*3 wallets may trade.*can be added/s) });
    expect(serverSays(200, { ...health, chainId: 31337 }, EXCHANGE)).toMatchObject({ ok: false, text: expect.stringMatching(/chain 31337/) });
    expect(serverSays(200, { ...health, exchange: `0x${'1'.repeat(40)}` }, EXCHANGE)).toMatchObject({ ok: false, text: expect.stringMatching(/another exchange/) });
    expect(serverSays(401, {}, EXCHANGE)).toMatchObject({ ok: false, text: expect.stringMatching(/EXCHANGE_SITE_SECRET is not the one of the server/) });
    expect(serverSays(null, null, EXCHANGE)).toMatchObject({ ok: false, text: expect.stringMatching(/does not answer/) });
  });
});

it('reads from the code whether mainnet is open here', () => {
  const code = readFileSync('src/lib/networks.ts', 'utf8');
  expect(codeState(code)).toEqual({ status: 'live', exchange: MAINNET_EXCHANGE });
  expect(codeState(code.replace(/\| null = '0x\w+';/, `| null = '${EXCHANGE}';`))).toEqual(open);
  const shut = code.replace(/\| null = '0x\w+';/, '| null = null;').replace(/(id: 'mainnet',[\s\S]*?status: )'live'/, "$1'prelaunch'");
  expect(codeState(shut)).toEqual({ status: 'prelaunch', exchange: null });
  expect(codeState('')).toEqual({ status: null, exchange: null });
});
it('its settings file never goes into git, and the example names every setting without a value', () => {
  expect(readFileSync('.gitignore', 'utf8')).toMatch(/^\.env\*$/m);
  const example = readSettings(readFileSync('.env.trial.example', 'utf8'));
  expect(Object.keys(example)).toEqual(['EXCHANGE_URL', 'EXCHANGE_SITE_SECRET', 'ARC_RPC_URL', 'DATABASE_URL_TESTNET', 'PG_BIN']);
  expect(Object.values(example).join('')).toBe('');
});
