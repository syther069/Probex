/**
 * Set up a NEW, EMPTY network database: db/schema.sql, then every file in db/migrations in order (mainnet plan 5.3).
 * It refuses a database that already has tables; there, apply one file at a time with scripts/apply-migration.mjs.
 *
 *   node scripts/setup-empty-database.mjs --network mainnet
 *       Try it (default): runs everything in one transaction, then forces a rollback. Nothing persists.
 *
 *   node scripts/setup-empty-database.mjs --network mainnet --apply --yes
 *       The same in one transaction, and commits. All of it or nothing. Only with the owner's OK.
 *
 * The accounts database has one file of its own: apply-migration.mjs db/migrations/accounts/001_admin_console.sql --accounts
 * The database address is never printed.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';
import { migrationTarget, splitStatements } from './migration-target.mjs';

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);

const DRY_RUN_MARKER = 'PROBEX_SETUP_DRY_RUN';

function fail(message) {
  console.error(`STOP: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const apply = args.includes('--apply');
if (!args.includes('--network')) fail('name the network: --network mainnet');
if (args.includes('--accounts')) fail('the accounts database is set up with apply-migration.mjs --accounts');
if (apply && !args.includes('--yes')) fail('--apply writes to the target database; add --yes once the owner has approved');

let target;
let sql;
try {
  target = migrationTarget(args, process.env);
} catch (error) {
  fail(error.message);
}
try {
  sql = neon(target.url);
} catch {
  // The driver's own message quotes the address, password included.
  fail(`${target.envName} is not a valid database address`);
}

const db = new URL('../db/', import.meta.url);
const files = ['schema.sql', ...readdirSync(new URL('migrations/', db)).filter((f) => f.endsWith('.sql')).sort().map((f) => `migrations/${f}`)];
const statements = files.flatMap((file) => splitStatements(readFileSync(new URL(file, db), 'utf8')));
console.log(`Target: ${target.label} database (${target.envName})`);
console.log(`${files.length} files, ${statements.length} statements`);

try {
  const [{ tables }] = await sql.query("select count(*)::int as tables from information_schema.tables where table_schema = 'public'");
  if (tables !== 0) fail(`this database already has ${tables} table(s). Apply one file at a time with scripts/apply-migration.mjs`);
  await sql.transaction([
    ...statements.map((s) => sql.query(s)),
    // Trying it out: the last statement always raises, so Postgres rolls everything back.
    ...(apply ? [] : [sql.query(`do $$ begin raise exception '${DRY_RUN_MARKER}'; end $$`)]),
  ]);
  if (!apply) fail('the try-out did not roll back as expected');
  console.log('DONE: every table was made in one transaction.');
} catch (error) {
  const message = error instanceof Error ? error.message : 'unknown error';
  if (apply || !message.includes(DRY_RUN_MARKER)) fail(`nothing was changed: ${message}`);
  console.log('TRY-OUT PASSED: every statement ran and was rolled back. Nothing changed.');
  console.log(`To do it (owner OK only): node scripts/setup-empty-database.mjs --network ${target.label} --apply --yes`);
}
