/**
 * Gives the live site the xAI key that this computer already uses: reads XAI_API_KEY from .env.local in the main folder and hands it
 * to Vercel as a secret for production. The key is not shown and never an argument of a program. The owner runs it:
 *   node scripts/deploy/site-xai-key.mjs C:/ArcSignal/.env.local
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const file = process.argv[2] ?? '.env.local';
const stop = (why) => { console.error(`STOP: ${why}`); process.exit(1); };
let key;
try { key = parseEnv(readFileSync(file, 'utf8')).XAI_API_KEY?.trim(); } catch { stop(`${file} cannot be read`); }
if (!key || !/^xai-[A-Za-z0-9_-]{20,}$/.test(key)) stop(`there is no xAI key in ${file}`);
const done = spawnSync('vercel env add XAI_API_KEY --environment production --type secret --force --yes --project arc-signal --scope team_gLl5o244KkFFm1fswgZiy8C8 --non-interactive', { input: key, shell: true, stdio: ['pipe', 'ignore', 'ignore'] });
if (done.status !== 0) stop('Vercel did not take it. Run: vercel login, then this again');
console.log('Done. The live site has the xAI key and uses it from its next build on.');
