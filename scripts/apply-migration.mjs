/**
 * Apply ONE reviewed migration file to one Neon database (HANDOFF rule 4: never re-run all migrations).
 *
 * Target (mainnet plan 5.3, see scripts/migration-target.mjs):
 *   (default) or --network testnet   the testnet database: DATABASE_URL_TESTNET, else the live DATABASE_URL
 *   --network mainnet                DATABASE_URL_MAINNET only
 *   --accounts                       DATABASE_URL_ACCOUNTS only
 *
 *   node scripts/apply-migration.mjs db/migrations/010_markets_index_chain.sql
 *       Dry run (default): runs every statement inside one transaction, then forces a rollback.
 *       Proves the SQL is valid against the live schema; nothing persists.
 *
 *   node scripts/apply-migration.mjs db/migrations/010_markets_index_chain.sql --apply --yes
 *       Runs the same statements in one transaction and commits. Only with the owner's OK.
 *
 * Statements are separated by a line `-- statement` (the repo's convention). The database URL is never printed.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { neon } from '@neondatabase/serverless';
import { migrationTarget } from './migration-target.mjs';

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);

function fail(message) {
  console.error(`STOP: ${message}`);
  process.exit(1);
}

const file = process.argv[2];
if (!file) fail('give the migration file path, e.g. db/migrations/010_markets_index_chain.sql');
const fullPath = resolve(file);
if (!fullPath.startsWith(resolve('db', 'migrations') + sep) || !fullPath.endsWith('.sql')) fail('only .sql files under db/migrations can be applied');
if (!existsSync(fullPath)) fail(`${file} not found`);

const statements = readFileSync(fullPath, 'utf8')
  .split('-- statement')
  .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
  .filter(Boolean);
if (statements.length === 0) fail('no statements found');

const apply = process.argv.includes('--apply');
if (apply && !process.argv.includes('--yes')) fail('--apply writes to the target database; add --yes once the owner has approved');

let target;
try {
  target = migrationTarget(process.argv.slice(3), process.env);
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
let sql;
try {
  sql = neon(target.url);
} catch {
  // The driver's own message quotes the address, password included.
  fail(`${target.envName} is not a valid database address`);
}

console.log(`Target: ${target.label} database (${target.envName})`);
console.log(`${file}: ${statements.length} statement(s)`);
for (const [i, s] of statements.entries()) console.log(`  ${i + 1}. ${s.split('\n')[0].slice(0, 140)}`);

const DRY_RUN_MARKER = 'ARCSIGNAL_MIGRATION_DRY_RUN';
try {
  if (apply) {
    await sql.transaction(statements.map((s) => sql.query(s)));
    console.log('APPLIED: all statements committed in one transaction.');
  } else {
    // The final statement always raises, so Postgres rolls the whole transaction back.
    await sql.transaction([
      ...statements.map((s) => sql.query(s)),
      sql.query(`do $$ begin raise exception '${DRY_RUN_MARKER}'; end $$`),
    ]);
    fail('dry run did not roll back as expected');
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  if (!apply && message.includes(DRY_RUN_MARKER)) {
    console.log('DRY RUN PASSED: every statement ran against the target schema and was rolled back. Nothing changed.');
    const flags = process.argv.slice(3).filter((a) => a !== '--apply' && a !== '--yes').join(' ');
    console.log(`To apply (owner OK only): node scripts/apply-migration.mjs ${file} ${flags ? `${flags} ` : ''}--apply --yes`);
  } else {
    fail(`migration failed, nothing committed: ${message}`);
  }
}
