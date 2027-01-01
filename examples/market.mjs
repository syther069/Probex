/**
 * One market of the exchange, straight from Arc mainnet. The ID is in the address of the market's page.
 *
 *   npm run example:market -- <market ID>
 */
import { read, usdc } from './arc.mjs';

const id = process.argv[2] ?? '';
if (!/^0x[0-9a-fA-F]{64}$/.test(id)) {
  console.error('Usage: npm run example:market -- <market ID>\nThe ID is the part after /market/ in the address of its page on https://theprobex.xyz');
  process.exit(1);
}
const STATUS = ['no match yet, so Arc does not know it', 'open', 'a result is proposed', 'disputed', 'final'];
const OUTCOME = ['none', 'YES', 'NO', 'cancelled'];
const time = (seconds) => (seconds ? new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'not known');
const [m, paused] = await Promise.all([read('market', id), read('marketPaused', id)]);
console.log(`${id}
  State    ${STATUS[m.status] ?? m.status}${paused ? ', paused' : ''}
  Result   ${OUTCOME[m.outcome] ?? m.outcome}
  Closes   ${time(m.closeTime)}
  Locked   ${usdc(m.locked)}`);
