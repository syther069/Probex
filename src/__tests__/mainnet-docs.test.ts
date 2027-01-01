import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { keccak256 } from 'viem';
import { describe, expect, it } from 'vitest';
import { docsArticles } from '@/lib/docs-config';
import { V2_1_EVENT_LIVENESS_SECONDS } from '@/lib/contracts-v2_1';
import { MAINNET_LIMITS, V3_DISPUTE_SECONDS } from '@/lib/mainnet-launch';
import { MAINNET_LIMITS_USDC, MAINNET_MOST_USDC, NETWORKS } from '@/lib/networks';
import { splitStatements } from '../../scripts/migration-target.mjs';

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const names = (path: string) => new Set([...read(path).matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
const FOLDER = 'docs/mainnet';
const runbooks = readdirSync(FOLDER).map((f) => join(FOLDER, f));
const PUBLIC_PAGE = 'content/docs/arc-mainnet.md';
/** What somebody reads first. Each has to fit the exchange that is live, and only that one. */
const FRONT = ['README.md', 'SECURITY.md', 'WHITEPAPER.md', 'docs/README.md', 'docs/architecture.md', 'docs/mainnet/README.md', 'docs/mainnet/claim-from-the-contract.md', 'examples/README.md'];

describe('the mainnet guide and runbooks', () => {
  it('the settings template has every value the V3 deploy script asks for', () => {
    const asked = [...read('script/DeployProbexV3.s.sol').matchAll(/vm\.env(?:Uint|Address|String|Bytes32)\("([A-Z0-9_]+)"\)/g)].map((m) => m[1]);
    expect(asked.length).toBeGreaterThan(20);
    expect(asked.filter((name) => !names('.env.mainnet.example').has(name))).toEqual([]);
  });

  it('has no secret in a template, and links only to files that exist', () => {
    for (const line of read('.env.mainnet.example').split('\n')) expect(line).not.toMatch(/(PRIVATE_KEY|SECRET|SETUP_CODE|DATABASE_URL)\w*=\S/);
    for (const file of [...runbooks, 'README.md']) {
      for (const [, target] of read(file).matchAll(/\]\((?!https?:|#)([^)#]+)\)/g)) expect(existsSync(join(file, '..', target)), `${file}: ${target}`).toBe(true);
    }
  });

  it('says the limits of the contract, the same as its record', () => {
    const { order, market, total } = MAINNET_LIMITS_USDC;
    const page = read(PUBLIC_PAGE);
    for (const row of [`One order | ${order} USDC`, `One market | ${market} USDC`, `All markets together | ${total} USDC`]) expect(page).toContain(row);
    expect(page).toContain(`it ends at ${MAINNET_MOST_USDC.order} USDC for one order, ${MAINNET_MOST_USDC.market} USDC in one market and ${MAINNET_MOST_USDC.total.toLocaleString('en-US')} USDC in all markets together`);
    // The first exchange is paused and empty. Nobody may be sent there.
    const first = JSON.parse(read('deployments/arc-5042-exchange-trial.json')).exchange;
    for (const file of [PUBLIC_PAGE, 'content/docs/contracts.md', 'README.md', 'SECURITY.md', 'src/lib/networks.ts']) expect(read(file), file).not.toMatch(new RegExp(`${first}|exchange-trial`, 'i'));
    expect(page).toContain(NETWORKS.mainnet.exchange!);
    for (const file of ['content/docs/faq.md', 'content/docs/fees-and-limits.md', 'README.md']) expect(read(file), file).toMatch(new RegExp(`\\b${order}\\b[^\\n]*\\b${market}\\b[^\\n]*\\b${total}\\b`));
    // The website's own rules, as the exchange server has them.
    const service = read('mainnet/server/src/service.rs');
    expect(service).toContain('MIN_BUY: u128 = 100_000;'); expect(page).toContain('Smallest buy | 0.10 USDC');
    expect(service).toContain('MAX_OPEN_ORDERS: usize = 20;'); expect(page).toContain('Waiting orders of one wallet | 20');
    expect(read('mainnet/core/src/lib.rs')).toContain('LAUNCH_FEE_BPS: u16 = 100;'); expect(page).toContain('**1%**');
    expect(read('src/contracts/exchange/ProbexExchange.sol')).toContain('MIN_DISPUTE_WINDOW = 24 hours;'); expect(page).toContain('at least 24 hours');
  });

  it('the front of the repository is about mainnet only, with its real address, roles, block and limits', () => {
    const record = JSON.parse(read('deployments/arc-5042-exchange-opening.json'));
    for (const file of FRONT) expect(read(file), file).not.toMatch(/testnet|test USDC|5042002|faucet/i);
    const page = read('README.md');
    for (const fact of [record.exchange, String(record.firstBlock), record.transaction, record.usdc, record.wallets.admin, record.wallets.arbiter, record.wallets.proposer, record.wallets.pauser, record.wallets.operator]) expect(page).toContain(fact);
    const most = MAINNET_MOST_USDC; const now = MAINNET_LIMITS_USDC;
    for (const row of [`One order | ${now.order} USDC | ${most.order} USDC`, `One market | ${now.market} USDC | ${most.market} USDC`, `All markets together | ${now.total} USDC | ${most.total.toLocaleString('en-US')} USDC`]) expect(page).toContain(row);
    for (const file of ['SECURITY.md', 'docs/mainnet/README.md', 'docs/mainnet/claim-from-the-contract.md', 'docs/mainnet/exchange-emergency.md']) expect(read(file), file).toContain(record.exchange);
    // The example reads the contract's own fields, in their order.
    const fields = /struct MarketState \{([\s\S]*?)\n    \}/.exec(read('src/contracts/exchange/ExchangeSettlement.sol'))![1].replace(/\/\/\/.*/g, '').match(/(\w+);/g);
    expect(/struct MarketState \{([^}]*)\}/.exec(read('examples/arc.mjs'))![1].match(/(\w+);/g)).toEqual(fields);
  });

  it('gives one dispute time and one seed range everywhere: the ones the code uses', () => {
    const hours = `${V3_DISPUTE_SECONDS / 3600n} hours`;
    expect(hours).toBe('24 hours');
    const template = read('.env.mainnet.example');
    // The oracle policy stores this as the shortest dispute time a price market may ever have.
    expect(template).toMatch(new RegExp(`^ORACLE_MIN_LIVENESS=${V3_DISPUTE_SECONDS}$`, 'm'));
    for (const file of [...runbooks, PUBLIC_PAGE, 'src/app/probex-console-internal/settlement/Queue.tsx']) {
      expect(read(file), file).not.toMatch(/(?:disput|propose)[^.\n]*\b2 hours|\b2 hours \(price\)|\b2 hours for/i);
    }
    const range = `${MAINNET_LIMITS.minSeed / 1_000_000n} to ${MAINNET_LIMITS.maxSeed / 1_000_000n}`;
    expect(range).toBe('10 to 100');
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

  it('no public text says that mainnet is closed or comes later, for as long as it is open', () => {
    // When this fails because mainnet was closed again, the texts have to say that too.
    expect(NETWORKS.mainnet.status).toBe('live');
    const wrong = /mainnet[^.|\n]{0,80}\b(not open|not deployed|closed|comes? (later|after)|is launching|will start|will open)|not (yet )?(open|deployed)[^.|\n]{0,60}mainnet|real money comes later|when it opens, (arc )?mainnet|before (mainnet|anything|real money)[^.|\n]{0,20}(opens|is used)|future mainnet|mainnet launch\b/i;
    const docs = readdirSync('content/docs').map((f) => `content/docs/${f}`);
    const pages = (readdirSync('src', { recursive: true, encoding: 'utf8' })).map((f) => `src/${f.replace(/\\/g, '/')}`)
      // The panel of a closed network is still in the code. The console speaks to the owner.
      .filter((f) => /\.tsx$/.test(f) && !/__tests__|MainnetPrelaunch|NetworkGate|NetworkBar|probex-console/.test(f));
    for (const file of [...docs, ...pages, 'src/lib/docs-config.ts', 'src/lib/docs-visuals.ts', 'src/lib/testnet-banner.ts', 'README.md', 'SECURITY.md', 'TERMS.md', 'PRIVACY.md', 'docs/README.md']) {
      // What was true on its day stays in the list of updates.
      const lines = read(file).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && !(file.endsWith('updates.md') && /^\d+ \w{3} \|/.test(l)));
      for (const line of lines) expect(line, file).not.toMatch(wrong);
    }
    expect(docsArticles.find((a) => a.slug === 'arc-mainnet')?.status).toBe('risk');
  });

  it('says on every page about real money that nobody outside has audited it', () => {
    for (const file of [PUBLIC_PAGE, 'content/docs/index.md', 'content/docs/faq.md', 'content/docs/security-and-risks.md', 'content/docs/contracts.md', 'content/docs/mainnet-resources.md', 'README.md']) {
      expect(read(file), file).toMatch(/(no outside firm has audited|not had an external audit)/i);
    }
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

  it('the schema changes no table that only a later migration makes, so an empty database can be set up', () => {
    const statements = splitStatements(readFileSync('db/schema.sql', 'utf8')) as string[];
    const made = new Set(statements.flatMap((x) => /^create table if not exists (\w+)/i.exec(x)?.[1] ?? []));
    const changed = statements.flatMap((x) => /^alter table (?!if exists )(\w+)/i.exec(x)?.[1] ?? []);
    expect(made.size).toBeGreaterThan(3);
    expect(changed.filter((table) => !made.has(table))).toEqual([]);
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
