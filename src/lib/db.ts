import type { NeonQueryFunction } from '@neondatabase/serverless';
import type { NetworkId } from './networks';
import { buildNetwork } from './network-selection';
import { networkEnv } from './networks-server';
import { openDatabase } from './open-database';

type Sql = NeonQueryFunction<false, false>;

let cachedSql: Sql | null = null;
const networkSql = new Map<NetworkId, Sql>();

/**
 * With no network: today's single database (DATABASE_URL or POSTGRES_URL). On a mainnet build that has a mainnet
 * database it is that one, so the console, the jobs and the public pages can never use two different databases.
 * With a network: that network's own database (mainnet plan 5.3). Mainnet reads DATABASE_URL_MAINNET only; testnet
 * reads DATABASE_URL_TESTNET, or the live DATABASE_URL while testnet is the build network (decision 7).
 */
export function getSql(network?: NetworkId): Sql {
  if (!network && buildNetwork() === 'mainnet' && networkEnv('DATABASE_URL', 'mainnet')) return getSql('mainnet');
  if (network) {
    const cached = networkSql.get(network);
    if (cached) return cached;
    const url = networkEnv('DATABASE_URL', network);
    if (!url) throw new Error(`Database for ${network} is not configured`);
    const sql = openDatabase(url, network);
    networkSql.set(network, sql);
    return sql;
  }

  if (cachedSql) return cachedSql;

  const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!connectionString) {
    throw new Error('Neon database is not configured. Set DATABASE_URL or POSTGRES_URL.');
  }
  cachedSql = openDatabase(connectionString, 'default');
  return cachedSql;
}
