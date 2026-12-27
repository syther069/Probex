import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { keccak256 } from 'viem';
import { describe, expect, it } from 'vitest';
import { docsArticles } from '@/lib/docs-config';
import { V2_1_EVENT_LIVENESS_SECONDS } from '@/lib/contracts-v2_1';
import { MAINNET_LIMITS, V3_DISPUTE_SECONDS } from '@/lib/mainnet-launch';
import { NETWORKS } from '@/lib/networks';
import { MAX_DAY_USDC, MAX_TRADE_USDC, MIN_TRADE_USDC } from '@/lib/trade-limits';
import { splitStatements } from '../../scripts/migration-target.mjs';

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const names = (path: string) => new Set([...read(path).matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
const FOLDER = 'docs/mainnet';
const runbooks = readdirSync(FOLDER).map((f) => join(FOLDER, f));
const PUBLIC_PAGE = 'content/docs/arc-mainnet.md';

describe('the mainnet guide and runbooks', () => {
  it('the settings template has every value the V3 deploy script asks for', () => {
    const asked = [...read('script/DeployProbexV3.s.sol').matchAll(/vm\.env(?:Uint|Address|String|Bytes32)\("([A-Z0-9_]+)"\)/g)].map((m) => m[1]);
    expect(asked.length).toBeGreaterThan(20);
    expect(asked.filter((name) => !names('.env.mainnet.example').has(name))).toEqual([]);
  });

  it('every setting named in the launch runbook is in a settings template', () => {
    const known = new Set([...names('.env.example'), ...names('.env.mainnet.example')]);
    const table = read(join(FOLDER, 'launch-runbook.md')).split('## 6.')[1].split('## 7.')[0];
    const named = [...table.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?:=[^`]*)?`/g)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(15);
    expect(named.filter((name) => !known.has(name) && name !== 'ORACLE_MIN_BOND')).toEqual([]);
  });

  it('has no secret in a template, and links only to files that exist', () => {
    for (const line of read('.env.mainnet.example').split('\n')) expect(line).not.toMatch(/(PRIVATE_KEY|SECRET|SETUP_CODE|DATABASE_URL)\w*=\S/);
    for (const file of [...runbooks, 'README.md']) {
      for (const [, target] of read(file).matchAll(/\]\((?!https?:|#)([^)#]+)\)/g)) expect(existsSync(join(file, '..', target)), `${file}: ${target}`).toBe(true);
    }
  });

  it('says the limits the code uses', () => {
    const page = read(PUBLIC_PAGE);
    const usdc = (n: bigint) => (n / 1_000_000n).toLocaleString('en-US');
    expect(page).toContain(`One buy is from ${usdc(MIN_TRADE_USDC)} to ${usdc(MAX_TRADE_USDC)} USDC. One wallet can buy for ${usdc(MAX_DAY_USDC)} USDC in 24 hours.`);
    expect(page).toContain(`a market can hold at most ${usdc(MAINNET_LIMITS.marketCap)} USDC, and all markets together at most ${usdc(MAINNET_LIMITS.protocolCap)} USDC`);
  });

  it('gives one dispute time and one seed range everywhere: the ones the code uses', () => {
    const hours = `${V3_DISPUTE_SECONDS / 3600n} hours`;
    expect(hours).toBe('24 hours');
    const template = read('.env.mainnet.example');
    // The oracle policy stores this as the shortest dispute time a price market may ever have.
    expect(template).toMatch(new RegExp(`^ORACLE_MIN_LIVENESS=${V3_DISPUTE_SECONDS}$`, 'm'));
    expect(read(PUBLIC_PAGE)).toContain(`Anyone can dispute a proposed result for ${hours}.`);
    expect(read(join(FOLDER, 'incident-runbook.md'))).toContain(`You have ${hours}, counted from the proposal.`);
    expect(read(join(FOLDER, 'launch-runbook.md'))).toContain(`Request, propose, wait ${hours}, finalize`);
    for (const file of [...runbooks, PUBLIC_PAGE, 'src/app/probex-console-internal/settlement/Queue.tsx']) {
      expect(read(file), file).not.toMatch(/(?:disput|propose)[^.\n]*\b2 hours|\b2 hours \(price\)|\b2 hours for/i);
    }
    const range = `${MAINNET_LIMITS.minSeed / 1_000_000n} to ${MAINNET_LIMITS.maxSeed / 1_000_000n}`;
    expect(range).toBe('10 to 100');
    expect(read(join(FOLDER, 'README.md'))).toContain(`0 or ${range} USDC`);
    for (const file of ['.env.example', '.env.mainnet.example']) expect(read(file), file).toContain(`USDC seeded into each mainnet market: ${range}, or 0`);
    for (const file of [...runbooks, '.env.example', '.env.mainnet.example']) expect(read(file), file).not.toMatch(/\b25`? to `?100\b/);
  });

  it('the deploy settings name the rules on the live address, with the hash of each file', () => {
    const template = read('.env.mainnet.example');
    const value = (name: string) => new RegExp(`^${name}=(.*)$`, 'm').exec(template)?.[1] ?? '';
    expect(template + runbooks.map(read).join('')).not.toContain('arc-signal.xyz');
    expect(value('CATEGORY_METADATA_BASE_URI')).toBe('https://theprobex.xyz/categories');
    for (const [prefix, policy, wait] of [['ORACLE', 1, V3_DISPUTE_SECONDS], ['EVENT_ORACLE', 2, V2_1_EVENT_LIVENESS_SECONDS]] as const) {
      const file = /^https:\/\/theprobex\.xyz\/(oracle-rules-v3-[\w-]+\.json)$/.exec(value(`${prefix}_RULES_URI`))![1];
      const bytes = readFileSync(join('public', file));
      expect(value(`${prefix}_RULES_HASH`)).toBe(keccak256(bytes));
      // Git must not change the line ends of a file whose hash is stored on chain.
      expect(read('.gitattributes')).toContain(`public/${file} -text`);
      expect(bytes.includes(13)).toBe(false);
      const rules = JSON.parse(bytes.toString('utf8'));
      expect(rules).toMatchObject({ network: 'Arc mainnet (chain 5042)', oraclePolicy: { policyId: policy, version: 1 } });
      expect(rules.process.disputes).toContain(`dispute window, which is at least ${wait / 3600n} hours`);
    }
  });

  it('says that mainnet is closed for as long as it is', () => {
    // When this fails because mainnet opened, follow step 7 of the launch runbook: the texts change with it.
    expect(NETWORKS.mainnet.status).toBe('prelaunch');
    expect(read(PUBLIC_PAGE)).toContain('Trading on Arc mainnet is not open.');
    expect(read('content/docs/mainnet-resources.md')).toContain('Probex is not open on Arc mainnet.');
    expect(read(join(FOLDER, 'README.md'))).toContain('**Status: closed.**');
    expect(docsArticles.find((a) => a.slug === 'arc-mainnet')?.status).toBe('planned');
  });

  it('never tells anyone to use a factory batch call by hand: it hides a failure', () => {
    for (const file of runbooks) expect(read(file)).not.toMatch(/cast send[^\n]*"batch/);
  });

  it('setting up a mainnet database never falls back to another one, and never prints an address', () => {
    // It runs in an empty folder, so no .env file is read. Every case stops before anything is sent.
    const script = resolve('scripts/setup-empty-database.mjs');
    const cwd = mkdtempSync(join(tmpdir(), 'probex-setup-'));
    const run = (args: string[], env: Record<string, string> = {}) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], {
        cwd, encoding: 'utf8', env: { ...process.env, DATABASE_URL: 'postgres://user:hidden@live.invalid/db', DATABASE_URL_MAINNET: '', ...env },
      });
      expect(status).toBe(1);
      expect(stdout + stderr).not.toContain('hidden');
      return stdout + stderr;
    };
    expect(run([])).toContain('name the network');
    expect(run(['--network', 'mainnet'])).toContain('DATABASE_URL_MAINNET is not set');
    expect(run(['--network', 'mainnet', '--apply'])).toContain('add --yes');
    expect(run(['--network', 'mainnet'], { DATABASE_URL_MAINNET: 'user:hidden@somewhere' })).toContain('DATABASE_URL_MAINNET is not a valid database address');
  }, 30_000);

  it.each([
    ['a mistyped address', 'postgres://user:hidden@bad host/db', 'is not a valid database address'],
    ['an address without a scheme', 'user:hidden@somewhere.invalid', 'is not a valid database address'],
    ['a database that cannot be reached', 'postgres://user:hidden@live.invalid/db', 'STOP: '],
  ])('neither database script prints the password for %s', (_, address, why) => {
    // The address is made up and can never resolve, and without --apply both scripts only try.
    const env = { ...process.env, DATABASE_URL_MAINNET: address, DATABASE_URL_ACCOUNTS: address };
    const setup = spawnSync(process.execPath, [resolve('scripts/setup-empty-database.mjs'), '--network', 'mainnet'], { cwd: mkdtempSync(join(tmpdir(), 'probex-setup-')), encoding: 'utf8', env });
    const migration = spawnSync(process.execPath, ['scripts/apply-migration.mjs', 'db/migrations/accounts/001_admin_console.sql', '--accounts'], { encoding: 'utf8', env });
    for (const { status, stdout, stderr } of [setup, migration]) {
      expect(status).toBe(1);
      expect(stdout + stderr).toContain(why);
      expect(stdout + stderr).not.toContain('hidden');
      expect(stderr).not.toContain('    at ');
    }
  }, 30_000);

  it.each([
    ['a mistyped address', 'postgres://user:hidden@bad host/db'],
    ['an address without a scheme', 'user:hidden@somewhere.invalid'],
  ])('the older scripts do not print the password either, for %s', (_, address) => {
    // An address the driver cannot read stops both before anything is sent. They run in an empty folder, so no .env is read.
    const cwd = mkdtempSync(join(tmpdir(), 'probex-scripts-'));
    for (const script of ['migrate-signals.mjs', 'backfill-market-chains.mts']) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [resolve('scripts', script)], { cwd, encoding: 'utf8', env: { ...process.env, DATABASE_URL: address, POSTGRES_URL: '' } });
      expect(status, script).toBe(1);
      expect(stdout + stderr, script).toContain('database address is not valid');
      expect(stdout + stderr, script).not.toContain('hidden');
    }
  }, 30_000);

  it('every script opens a database through one of the two safe ways', () => {
    for (const file of readdirSync('scripts').filter((f) => /\.m[jt]s$/.test(f))) {
      const source = read(join('scripts', file));
      if (!/\bneon\(/.test(source)) continue;
      expect(source, file).toMatch(/try \{\n  sql = neon\(target\.url\);\n\} catch \{/);
      expect(source.match(/\bneon\(/g), file).toHaveLength(1);
    }
  });

  it('splits the schema and every migration into whole statements', () => {
    const files = ['db/schema.sql', ...readdirSync('db/migrations').filter((f) => f.endsWith('.sql')).map((f) => `db/migrations/${f}`)];
    for (const file of files) {
      const statements = splitStatements(readFileSync(file, 'utf8')) as string[];
      expect(statements.length, file).toBeGreaterThan(0);
      for (const s of statements) {
        expect(s, file).toMatch(/^(create|alter|insert|update|drop|do|delete|comment|with)\b/i);
        expect(s.split('$$').length % 2, `${file}: ${s.slice(0, 80)}`).toBe(1);
        if (!s.includes('$$')) expect(s.replace(/;\s*$/, ''), file).not.toContain(';');
      }
    }
  });
});
