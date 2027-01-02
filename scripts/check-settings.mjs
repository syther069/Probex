/**
 * Checks the settings of the website before it is built for the public: `npm run check:settings`. It runs at the start of every
 * build. Only a production build on Vercel stops when something is wrong; the site that is live then stays as it is.
 *
 * It names a setting and what is wrong with it, and never shows a value. With `--ask`, and before a production build, it also asks
 * the exchange server, Arc and the databases whether they answer. That is a warning only: an outage somewhere else must not stop
 * a fix from going out.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { codeState, serverSays } from './trial-site.mjs';

const MAINNET = '5042';
const TESTNET = '5042002';
const PRIVATE_KEY = /^(?:0x)?[0-9a-fA-F]{64}$/;
const SECRET_START = /^(?:xai-|gsk_|sk-|npg_|AIza)/;

const given = (env, name) => env[name]?.trim() || undefined;
const parsed = (value) => (value && URL.canParse(value) ? new URL(value) : null);
/** Which database an address leads to. Neon's pooled and direct address are the same one. */
const database = (value) => {
  const url = parsed(value);
  return url ? `${url.hostname.replace('-pooler.', '.')}${url.pathname}` : null;
};

/** Everything that must stop a public build, in words. Names only, never a value. */
export function settingProblems(env, code) {
  const out = [];
  const has = (name) => given(env, name);
  const network = has('NEXT_PUBLIC_ARC_NETWORK') ?? 'mainnet';
  if (!['testnet', 'mainnet'].includes(network)) out.push('NEXT_PUBLIC_ARC_NETWORK must be testnet or mainnet.');

  // What mainnet needs while it is open in the code.
  if (code.status === 'live' && code.exchange) {
    const server = parsed(has('EXCHANGE_URL'));
    if (!has('EXCHANGE_URL')) out.push('EXCHANGE_URL is missing: the address of the exchange server.');
    else if (server?.protocol !== 'https:' || server.pathname !== '/' || server.search || server.hash || server.username || server.password) out.push('EXCHANGE_URL must start with https:// and be only the host.');
    if (!/^[\x21-\x7e]{32,}$/.test(has('EXCHANGE_SITE_SECRET') ?? '')) out.push('EXCHANGE_SITE_SECRET is missing, has a space or is shorter than 32 characters.');
    if (!has('DATABASE_URL_MAINNET')) out.push('DATABASE_URL_MAINNET is missing.');
  }
  if (network === 'testnet' && !has('DATABASE_URL_TESTNET') && !has('DATABASE_URL') && !has('POSTGRES_URL')) out.push('DATABASE_URL is missing: the testnet database.');

  const databases = ['DATABASE_URL_MAINNET', 'DATABASE_URL_TESTNET', 'DATABASE_URL', 'DATABASE_URL_ACCOUNTS'];
  for (const name of databases) if (has(name) && !/^postgres(?:ql)?:$/.test(parsed(has(name))?.protocol ?? '')) out.push(`${name} is not the address of a Postgres database.`);
  const mainnet = database(has('DATABASE_URL_MAINNET'));
  // A mainnet build may name its one database twice.
  for (const name of network === 'testnet' ? ['DATABASE_URL_TESTNET', 'DATABASE_URL'] : ['DATABASE_URL_TESTNET']) {
    if (mainnet && database(has(name)) === mainnet) out.push(`${name} and DATABASE_URL_MAINNET are the same database. Testnet and mainnet must never share one.`);
  }

  // The chain ids, where they are given.
  const chain = network === 'testnet' ? TESTNET : MAINNET;
  if (has('NEXT_PUBLIC_ARC_CHAIN_ID') && has('NEXT_PUBLIC_ARC_CHAIN_ID') !== chain) out.push(`NEXT_PUBLIC_ARC_CHAIN_ID is not the chain of ${network} (${chain}).`);
  if (has('NEXT_PUBLIC_ARC_TESTNET_CHAIN_ID') && has('NEXT_PUBLIC_ARC_TESTNET_CHAIN_ID') !== TESTNET) out.push(`NEXT_PUBLIC_ARC_TESTNET_CHAIN_ID is not ${TESTNET}.`);

  for (const [name, raw] of Object.entries(env)) {
    const value = raw?.trim();
    if (!value) continue;
    if (/(?:CONTRACT|FACTORY|ROUTER|ORACLE|ANCHOR)_ADDRESS(?:_MAINNET|_TESTNET)?$/.test(name) && !/^0x[0-9a-fA-F]{40}$/.test(value)) out.push(`${name} is not an address.`);
    if (/RPC_URL/.test(name) && parsed(value)?.protocol !== 'https:') out.push(`${name} must start with https://.`);
    // Everything that starts like this is sent to every visitor.
    if (name.startsWith('NEXT_PUBLIC_') && (PRIVATE_KEY.test(value) || SECRET_START.test(value) || /^postgres/.test(value))) out.push(`${name} holds a secret, and every visitor can read it. Take it out and replace that secret.`);
  }
  if (has('ACCOUNT_SESSION_SECRET') && has('ACCOUNT_SESSION_SECRET').length < 32) out.push('ACCOUNT_SESSION_SECRET is shorter than 32 characters, so nobody can sign in.');
  return out;
}

const within = (promise, ms = 8_000) => {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error('no answer')), ms); })]).finally(() => clearTimeout(timer));
};

/**
 * Who does not answer, or answers for something else. Never the address, which can hold a key.
 * @param {Record<string, string | undefined>} env
 * @param {{ exchange: string | null }} code
 * @param {{ ask?: (url: string, options: any) => Promise<Response>, query?: (url: string) => Promise<unknown> }} [how]
 * @returns {Promise<string[]>}
 */
export async function serviceWarnings(env, code, { ask = fetch, query } = {}) {
  const out = [];
  const json = async (url, options = {}) => {
    const r = await within(ask(url, { redirect: 'error', cache: 'no-store', ...options }));
    return { status: r.status, body: await within(r.json()).catch(() => null) };
  };
  const checks = [];
  if (given(env, 'EXCHANGE_URL') && given(env, 'EXCHANGE_SITE_SECRET')) {
    checks.push(json(`${given(env, 'EXCHANGE_URL').replace(/\/$/, '')}/v1/health`, { headers: { authorization: `Bearer ${given(env, 'EXCHANGE_SITE_SECRET')}` } })
      .catch(() => ({ status: null, body: null })).then(({ status, body }) => { const said = serverSays(status, body, code.exchange); if (!said.ok) out.push(status === null ? 'The exchange server does not answer.' : said.text); }));
  }
  const network = given(env, 'NEXT_PUBLIC_ARC_NETWORK') ?? 'mainnet';
  for (const [name, chain] of [['ARC_RPC_URL', network === 'testnet' ? TESTNET : MAINNET], ['ARC_RPC_URL_MAINNET', MAINNET], ['ARC_RPC_URL_TESTNET', TESTNET]]) {
    if (!given(env, name)) continue;
    checks.push(json(given(env, name), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' })
      .then(({ body }) => { if (Number(body?.result) !== Number(chain)) out.push(`The Arc node of ${name} does not say that it is chain ${chain}.`); }, () => { out.push(`The Arc node of ${name} does not answer.`); }));
  }
  if (query) {
    for (const name of ['DATABASE_URL_MAINNET', 'DATABASE_URL_TESTNET', 'DATABASE_URL', 'DATABASE_URL_ACCOUNTS']) {
      if (given(env, name)) checks.push(within((async () => query(given(env, name)))()).then(() => undefined, () => { out.push(`The database of ${name} does not answer.`); }));
    }
  }
  await Promise.all(checks);
  return out.sort();
}

async function main() {
  const live = process.env.VERCEL_ENV === 'production';
  const code = codeState(readFileSync('src/lib/networks.ts', 'utf8'));
  // Elsewhere, for example in CI or on a new computer, most settings are missing on purpose.
  if (!live && !process.argv.includes('--ask')) return console.log('Settings: checked only before a public build. To check them here: npm run check:settings -- --ask');
  const problems = settingProblems(process.env, code);
  for (const problem of problems) console.error(`Settings: ${problem}`);
  // Without the database driver the databases are not asked. That alone must not stop a build.
  const driver = await import('../src/lib/open-database.ts').catch(() => null);
  const query = driver ? (url) => driver.openDatabase(url, 'site')`select 1` : undefined;
  for (const warning of await serviceWarnings(process.env, code, { query })) console.warn(`Warning: ${warning}`);
  if (problems.length > 0) { console.error(`Settings: ${problems.length} to fix. Nothing was built.`); process.exitCode = 1; return undefined; }
  return console.log('Settings: everything that is needed is there.');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
