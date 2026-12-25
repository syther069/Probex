import type { NeonQueryFunction } from '@neondatabase/serverless';
import { openDatabase } from './open-database';

let cachedSql: NeonQueryFunction<false, false> | null = null;

/** The small database shared by both networks for user accounts (mainnet plan 5.5). Reads DATABASE_URL_ACCOUNTS only. */
export function getAccountsSql(): NeonQueryFunction<false, false> {
  if (cachedSql) return cachedSql;
  const url = process.env.DATABASE_URL_ACCOUNTS?.trim();
  if (!url) throw new Error('Accounts database is not configured. Set DATABASE_URL_ACCOUNTS.');
  cachedSql = openDatabase(url, 'accounts');
  return cachedSql;
}
