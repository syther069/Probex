/**
 * Which database a migration goes to (mainnet plan 5.3). Pure: reads argv and env, never connects.
 *
 *   (no flag) or --network testnet   DATABASE_URL_TESTNET, else the live DATABASE_URL (decision 7: live = testnet)
 *   --network mainnet                DATABASE_URL_MAINNET only
 *   --accounts                       DATABASE_URL_ACCOUNTS only
 */
function present(value) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function migrationTarget(argv, env) {
  const networkIndex = argv.indexOf('--network');
  const accounts = argv.includes('--accounts');
  if (networkIndex !== -1 && accounts) throw new Error('choose one target: --network <name> or --accounts');

  if (accounts) {
    const url = present(env.DATABASE_URL_ACCOUNTS);
    if (!url) throw new Error('DATABASE_URL_ACCOUNTS is not set');
    return { label: 'accounts', envName: 'DATABASE_URL_ACCOUNTS', url };
  }

  const network = networkIndex === -1 ? 'testnet' : argv[networkIndex + 1];
  if (network === 'mainnet') {
    const url = present(env.DATABASE_URL_MAINNET);
    if (!url) throw new Error('DATABASE_URL_MAINNET is not set');
    return { label: 'mainnet', envName: 'DATABASE_URL_MAINNET', url };
  }
  if (network !== 'testnet') throw new Error('--network must be testnet or mainnet');

  for (const envName of ['DATABASE_URL_TESTNET', 'DATABASE_URL', 'POSTGRES_URL']) {
    const url = present(env[envName]);
    if (url) return { label: 'testnet', envName, url };
  }
  throw new Error('DATABASE_URL_TESTNET (or DATABASE_URL) is not set');
}

/**
 * The statements of one SQL file. Files with `-- statement` lines are split there, because their functions contain
 * semicolons; the others are split at each semicolon. Comments are dropped.
 */
export function splitStatements(text) {
  const parts = text.includes('-- statement')
    ? text.split('-- statement').map((part) => part.replace(/^\s*--.*$/gm, ''))
    : text.replace(/--.*$/gm, '').split(';');
  return parts.map((part) => part.trim()).filter(Boolean);
}
