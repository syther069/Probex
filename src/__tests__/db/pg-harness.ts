/**
 * Real Postgres for concurrency tests, on a disposable LOCAL database only (independent audit follow-up).
 *
 * Set X_INTENTS_TEST_DATABASE_URL to a Postgres on localhost whose database name contains "test", for example
 *   postgres://postgres:postgres@127.0.0.1:55432/xintents_test
 * Anything else (a Neon or other remote host, a name without "test", DATABASE_URL itself) is refused, so these tests
 * can never touch the shared Neon or production database. Each run creates its own schema, applies only the X Intents
 * migrations (014, 016, 017) into it and drops it afterwards.
 *
 * Needs the `pg` package (not a dependency of the app; loaded by name at run time, so the app never bundles it).
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const TEST_DB_ENV = 'X_INTENTS_TEST_DATABASE_URL';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const MIGRATIONS = ['014_x_intents.sql', '016_x_intents_evidence.sql', '017_ai_usage.sql'];

/** Why this URL may not be used, or null when it is a local disposable test database. */
export function refuseTestDatabase(url: string | undefined, env: Record<string, string | undefined> = process.env): string | null {
  if (!url) return `${TEST_DB_ENV} is not set`;
  let u: URL;
  try { u = new URL(url); } catch { return 'not a URL'; }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') return 'not a postgres URL';
  if (!LOCAL_HOSTS.has(u.hostname)) return `host ${u.hostname} is not local`;
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!/test/i.test(db)) return `database "${db}" does not have "test" in its name`;
  for (const name of ['DATABASE_URL', 'POSTGRES_URL']) if (env[name] && env[name] === url) return `the URL is the app's ${name}`;
  return null;
}

type PgPool = { query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; connect(): Promise<PgClient>; end(): Promise<void> };
type PgClient = { query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; release(): void };
type Query = { text: string; values: unknown[] } & PromiseLike<Record<string, unknown>[]>;

/** A stand-in for getSql() (@neondatabase/serverless) over a pg pool: tagged templates and sql.transaction([...]). */
export function neonLike(pool: PgPool) {
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]): Query => {
    let text = strings[0];
    values.forEach((_, i) => { text += `$${i + 1}${strings[i + 1]}`; });
    return { text, values, then: (ok, fail) => pool.query(text, values).then((r) => r.rows).then(ok, fail) };
  }) as ((strings: TemplateStringsArray, ...values: unknown[]) => Query) & { transaction(qs: Query[]): Promise<Record<string, unknown>[][]> };
  sql.transaction = async (qs) => {
    const client = await pool.connect();
    try {
      await client.query('begin');
      const out: Record<string, unknown>[][] = [];
      for (const q of qs) out.push((await client.query(q.text, q.values)).rows);
      await client.query('commit');
      return out;
    } catch (error) {
      await client.query('rollback').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  };
  return sql;
}

/** A fresh schema with the X Intents tables, and a getSql stand-in bound to it. */
export async function openTestDatabase(url: string) {
  const refusal = refuseTestDatabase(url);
  if (refusal) throw new Error(`refusing the test database: ${refusal}`);
  const name = 'pg';
  const pg = (await import(/* webpackIgnore: true */ name)) as { default?: { Pool: new (o: object) => PgPool }; Pool?: new (o: object) => PgPool };
  const Pool = pg.Pool ?? pg.default?.Pool;
  if (!Pool) throw new Error('the pg package has no Pool');
  const schema = `xi_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = new Pool({ connectionString: url, max: 1 });
  await admin.query(`create schema ${schema}`);
  await admin.end();
  const pool = new Pool({ connectionString: url, max: 16, options: `-c search_path=${schema}` });
  // Statements are separated by "-- statement" lines, as the migration runner applies them.
  for (const file of MIGRATIONS) {
    for (const statement of readFileSync(path.join(process.cwd(), 'db', 'migrations', file), 'utf8').split(/^-- statement\s*$/m)) {
      if (statement.replace(/--.*$/gm, '').trim()) await pool.query(statement);
    }
  }
  return {
    sql: neonLike(pool),
    pool,
    async close() {
      await pool.end();
      const drop = new Pool({ connectionString: url, max: 1 });
      await drop.query(`drop schema if exists ${schema} cascade`);
      await drop.end();
    },
  };
}
