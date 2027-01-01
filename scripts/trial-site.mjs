/**
 * Starts the trial of Arc mainnet on this computer: `npm run trial`. Both networks with the switch, and the owner's console with a
 * passkey on localhost. Steps: docs/mainnet/exchange-runbook.md.
 *
 * It needs a copy of the code where mainnet is open (the commit on the branch trial-open) and the settings file .env.trial (.env.trial.example). It names what is missing
 * and never prints a value. The passkeys are kept in a small Postgres of their own under .probex-trial in the user folder; the accounts
 * database, the keys and the jobs of the public site are not used, whatever other settings files lie in this folder.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PORT = 3105;
const DATABASE_PORT = 55432;
const CONSOLE = 'owner-console-on-this-computer';
const SETTINGS = '.env.trial';
const MIGRATION = 'db/migrations/accounts/001_admin_console.sql';

/** NAME=value lines. Quotes around a value and spaces at its ends do not count. */
export function readSettings(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const found = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (found) out[found[1]] = found[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

/** What src/lib/networks.ts says about mainnet in this copy of the code. */
export function codeState(networks) {
  const exchange = /export const MAINNET_EXCHANGE[^=]*=\s*(?:'(0x[0-9a-fA-F]{40})'|null)/.exec(networks)?.[1] ?? null;
  const mainnet = networks.slice(networks.indexOf("id: 'mainnet'"));
  return { status: networks.includes("id: 'mainnet'") ? /status: '(\w+)'/.exec(mainnet)?.[1] ?? null : null, exchange };
}

const onlyHost = (value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password;
};

/** Everything that stops the start, in words. Names only, never a value. */
export function problems(settings, code) {
  const out = [];
  if (code.status !== 'live') out.push('Mainnet is closed in this copy of the code. The opening is the commit on the branch trial-open.');
  else if (!code.exchange) out.push('The address of the exchange is not in the code yet: MAINNET_EXCHANGE in src/lib/networks.ts. It comes from deployments/arc-5042-exchange-opening.json.');
  for (const name of Object.keys(settings)) {
    if (/KEY|MNEMONIC|SEED|PHRASE|PASSWORD|EXCHANGE_DATABASE/i.test(name)) out.push(`${name} does not belong in ${SETTINGS}. Take it out: this site needs no key and no address of the exchange server's database.`);
  }
  // Neither of the two: there is no server yet, and the site starts and says so.
  if (settings.EXCHANGE_SITE_SECRET && !settings.EXCHANGE_URL) out.push('EXCHANGE_URL is missing: the address of the exchange server.');
  else if (settings.EXCHANGE_URL && !onlyHost(settings.EXCHANGE_URL)) out.push('EXCHANGE_URL must start with https:// and be only the host, without anything after it.');
  if (settings.EXCHANGE_URL && !settings.EXCHANGE_SITE_SECRET) out.push('EXCHANGE_SITE_SECRET is missing: the same secret as on the exchange server.');
  else if (settings.EXCHANGE_SITE_SECRET && !/^[\x21-\x7e]{32,}$/.test(settings.EXCHANGE_SITE_SECRET)) out.push('EXCHANGE_SITE_SECRET must have at least 32 characters and no space.');
  if (settings.ARC_RPC_URL && !settings.ARC_RPC_URL.startsWith('https://')) out.push('ARC_RPC_URL must start with https://.');
  return out;
}

/** Settings of the public site that this copy must never use. Empty counts as set, so a .env.local cannot bring them back. */
const NOT_HERE = [
  'CRON_SECRET', 'POSTGRES_URL', 'RESOLVER_PRIVATE_KEY', 'SETTLEMENT_PROPOSER_PRIVATE_KEY', 'PAUSE_GUARDIAN_PRIVATE_KEY', 'ANCHOR_PRIVATE_KEY', 'EXCHANGE_LOCAL_URL', 'NEXT_PUBLIC_EXCHANGE_LOCAL',
];

/** The public addresses of the testnet site, from deployments/arc-5042002-v2_1.json. Without them its list would be empty, which is not true. */
export function testnetContracts({ contracts, deploymentBlock }) {
  return {
    NEXT_PUBLIC_ENABLE_V2_1: 'true', NEXT_PUBLIC_ARCSIGNAL_V2_1_FACTORY_ADDRESS: contracts.factory, NEXT_PUBLIC_ARCSIGNAL_V2_1_ROUTER_ADDRESS: contracts.router,
    NEXT_PUBLIC_ARCSIGNAL_V2_1_DEPLOYMENT_BLOCK: deploymentBlock,
  };
}

export function siteEnv(settings, { setupCode, port, database }) {
  return {
    ...Object.fromEntries(NOT_HERE.map((name) => [name, ''])),
    NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_ARC_NETWORK: 'testnet', NEXT_PUBLIC_NETWORK_SWITCH: 'true', MAINTENANCE_MODE: 'false',
    NEXT_PUBLIC_ARC_RPC_URL_MAINNET: settings.ARC_RPC_URL ?? '', DATABASE_URL: settings.DATABASE_URL_TESTNET ?? '', DATABASE_URL_TESTNET: settings.DATABASE_URL_TESTNET ?? '',
    EXCHANGE_URL: settings.EXCHANGE_URL ?? '', EXCHANGE_SITE_SECRET: settings.EXCHANGE_SITE_SECRET ?? '',
    SITE_URL: `http://localhost:${port}`, ADMIN_RP_ID: 'localhost', ADMIN_CONSOLE_PATH: CONSOLE, ADMIN_SETUP_CODE: setupCode,
    DATABASE_URL_ACCOUNTS: `postgres://trial@db.localtest/accounts?port=${database}`,
  };
}

export const NO_SERVER = 'No exchange server is named in .env.trial. The site starts, but it has no market and takes no order. In the console, looking at the exchange, pausing and proposing work, because they go straight to Arc.';

/** The first answer of the exchange server, in words. `status` null: none came. */
export function serverSays(status, health, exchange) {
  if (status === null) return { ok: false, text: 'The exchange server does not answer. The site starts anyway: pausing, proposing and finalizing work without it.' };
  if (status === 401) return { ok: false, text: 'EXCHANGE_SITE_SECRET is not the one of the server.' };
  if (status !== 200 || typeof health?.exchange !== 'string') return { ok: false, text: `The exchange server answered with ${status}, which this site does not understand.` };
  if (health.chainId !== 5042) return { ok: false, text: `The exchange server is for chain ${health.chainId} and not for Arc mainnet (5042).` };
  if (health.exchange.toLowerCase() !== exchange?.toLowerCase()) return { ok: false, text: 'The exchange server is for another exchange than the one in src/lib/networks.ts. Nothing can be signed with it.' };
  const who = health.tradingWallets === null ? 'Every wallet may trade' : `${health.tradingWallets} ${health.tradingWallets === 1 ? 'wallet' : 'wallets'} may trade`;
  return { ok: true, text: `The exchange server answers. ${who}. Markets ${health.marketRequests ? 'can be added in the console' : 'cannot be added in the console: EXCHANGE_MARKET_REQUESTS is not on'}.` };
}

// ------------------------------------------------------------------------------------------------- starting it

class Stop extends Error {}
const say = (text) => console.log(text);

/** The Postgres programs, in quiet. Their own words only when something fails. */
function tool(bin, name, args, { quiet = false } = {}) {
  const file = join(bin, process.platform === 'win32' ? `${name}.exe` : name);
  // `pg_ctl start` leaves a program behind that keeps an open pipe, so nothing is read from it.
  const done = spawnSync(file, args, { encoding: 'utf8', stdio: quiet ? 'ignore' : 'pipe', windowsHide: true });
  if (done.error) throw new Stop(`${name} could not be started. Is PG_BIN the folder with the Postgres programs?`);
  return { ok: done.status === 0, out: (done.stdout ?? '').trim(), why: (done.stderr ?? '').trim() };
}

/** A small Postgres only for the passkeys, on this computer only. It stays between two starts. */
function accounts(bin, home) {
  const data = join(home, 'accounts');
  if (!existsSync(join(data, 'PG_VERSION'))) {
    say('First start: making the small database for your passkeys.');
    const made = tool(bin, 'initdb', ['-D', data, '-U', 'trial', '-A', 'trust', '-E', 'UTF8', '--no-locale']);
    if (!made.ok) throw new Stop(`The database could not be made: ${made.why}`);
  }
  if (!tool(bin, 'pg_ctl', ['-D', data, 'status']).ok) {
    const log = join(home, 'accounts.log');
    const up = tool(bin, 'pg_ctl', ['-D', data, '-l', log, '-w', '-o', `-p ${DATABASE_PORT} -c listen_addresses=127.0.0.1`, 'start'], { quiet: true });
    if (!up.ok) throw new Stop(`The database did not start. Perhaps another program uses port ${DATABASE_PORT}. Its own words are in ${log}`);
  }
  const at = (database, ...args) => tool(bin, 'psql', ['-h', '127.0.0.1', '-p', String(DATABASE_PORT), '-U', 'trial', '-d', database, '-v', 'ON_ERROR_STOP=1', '-qtA', ...args]);
  if (at('postgres', '-c', "select 1 from pg_database where datname = 'accounts'").out !== '1' && !at('postgres', '-c', 'create database accounts').ok) throw new Stop('The database for the passkeys could not be made.');
  const tables = at('accounts', '-f', MIGRATION);
  if (!tables.ok) throw new Stop(`The tables for the passkeys could not be made: ${tables.why}`);
  return () => { tool(bin, 'pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'], { quiet: true }); };
}

/** The code for registering a passkey. It stays the same between two starts and is only in this file. */
function setupCode(home) {
  const file = join(home, 'setup-code.txt');
  if (!existsSync(file)) writeFileSync(file, `${randomBytes(20).toString('hex')}\n`, { mode: 0o600 });
  return { file, code: readFileSync(file, 'utf8').trim() };
}

const node = (args, env) => spawn(process.execPath, args, { stdio: 'inherit', env });
const ended = (child) => new Promise((done) => { child.on('exit', (code) => done(code ?? 1)); });

/** Builds again only when the code or a setting that is built in has changed. */
async function build(env) {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout ?? '';
  const built = Object.entries(env).filter(([name]) => name.startsWith('NEXT_PUBLIC_')).sort().join('\n');
  const stamp = createHash('sha256').update(`${git('rev-parse', 'HEAD')}${git('diff', 'HEAD', '--', 'src', 'public', 'content', 'next.config.mjs', 'package.json')}${built}`).digest('hex');
  const file = join('.next', 'trial-stamp');
  if (existsSync(join('.next', 'BUILD_ID')) && existsSync(file) && readFileSync(file, 'utf8') === stamp) return;
  say('Building the site. This takes a few minutes, and only after a change.');
  if (await ended(node(['node_modules/next/dist/bin/next', 'build', '--webpack'], env)) !== 0) throw new Stop('The site could not be built. The reason stands above.');
  writeFileSync(file, stamp);
}

async function askServer(settings, exchange) {
  const answer = await fetch(new URL('/v1/health', settings.EXCHANGE_URL), { headers: { authorization: `Bearer ${settings.EXCHANGE_SITE_SECRET}` }, redirect: 'error', signal: AbortSignal.timeout(30_000) })
    .then(async (r) => ({ status: r.status, health: await r.json().catch(() => null) }), () => ({ status: null, health: null }));
  const said = serverSays(answer.status, answer.health, exchange);
  say(`${said.ok ? '' : 'ATTENTION: '}${said.text}`);
}

async function main() {
  if (!existsSync('src/lib/networks.ts')) throw new Stop('Start this in the main folder of the project.');
  if (!existsSync(SETTINGS)) throw new Stop(`${SETTINGS} is missing. Copy .env.trial.example to ${SETTINGS} and fill it in.`);
  const settings = readSettings(readFileSync(SETTINGS, 'utf8'));
  const code = codeState(readFileSync('src/lib/networks.ts', 'utf8'));
  const wrong = problems(settings, code);
  const bin = settings.PG_BIN || join(homedir(), 'tools', 'postgres-17', 'bin');
  if (!existsSync(join(bin, process.platform === 'win32' ? 'initdb.exe' : 'initdb'))) wrong.push('The Postgres programs were not found. Name their folder in PG_BIN.');
  if (wrong.length) throw new Stop(`Not started:\n- ${wrong.join('\n- ')}`);

  if (settings.EXCHANGE_URL) await askServer(settings, code.exchange); else say(`ATTENTION: ${NO_SERVER}`);
  if (process.argv.includes('--check')) return;

  const home = join(homedir(), '.probex-trial');
  mkdirSync(home, { recursive: true });
  const { file, code: setup } = setupCode(home);
  const own = { ...testnetContracts(JSON.parse(readFileSync('deployments/arc-5042002-v2_1.json', 'utf8'))), ...siteEnv(settings, { setupCode: setup, port: PORT, database: DATABASE_PORT }) };
  const env = { ...process.env, ...own };
  // Next reads these files by itself. Every name in them that is not set here is emptied, so this copy never touches the public site.
  const others = ['.env', '.env.local', '.env.production', '.env.production.local'].filter((f) => existsSync(f));
  for (const f of others) for (const name of Object.keys(readSettings(readFileSync(f, 'utf8')))) env[name] = own[name] ?? '';
  if (others.length) say(`The trial site does not use ${others.join(' and ')}.`);
  await build(env);
  const stopDatabase = accounts(bin, home);
  try {
    say(`\nThe site:     http://localhost:${PORT}\nThe console:  http://localhost:${PORT}/${CONSOLE}?net=mainnet\nThe first time, register your passkey at http://localhost:${PORT}/${CONSOLE}/setup\nThe setup code is in ${file}\nStop everything with Ctrl+C.\n`);
    const bridge = pathToFileURL(resolve('scripts/trial/local-accounts.mjs')).href;
    process.on('SIGINT', () => {}); // the site gets it too, ends, and then the database is stopped below
    await ended(node(['--import', bridge, 'node_modules/next/dist/bin/next', 'start', '-H', 'localhost', '-p', String(PORT)], { ...env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${bridge}`.trim() }));
  } finally {
    stopDatabase();
    say('The site and its small database are stopped. Your passkeys stay.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Stop ? error.message : `The trial site stopped: ${error instanceof Error ? error.name : 'unknown'}`);
    process.exitCode = 1;
  });
}
