/**
 * What the exchange costs on Arc, measured on Arc mainnet's own node with its real USDC. It only asks for estimates on
 * replaced state (eth_estimateGas, eth_call). Nothing is signed and nothing is sent.
 *
 *   ARC_MAINNET_RPC_URL=https://rpc.mainnet.arc.io EXCHANGE_GAS_STEPS=true \
 *     forge test --match-path test/exchange/Exchange.fork.t.sol --match-test testSaveSteps
 *   node test/exchange/measure-gas.mjs deployments/dry-run
 */
import { readFileSync } from 'node:fs';

const RPC = 'https://rpc.mainnet.arc.io';
const GWEI = 25;
const USDC = '0x3600000000000000000000000000000000000000';
const dir = process.argv[2] ?? 'deployments/dry-run';
const read = (f) => JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'));
const { exchange, create, steps } = read('exchange-steps.json');
const word = (x) => `0x${BigInt(x).toString(16).padStart(64, '0')}`;

async function rpc(method, params) {
  for (let t = 0; ; t += 1) {
    const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const text = await r.text();
    if ((r.status === 429 || r.status >= 500) && t < 6) { await new Promise((k) => setTimeout(k, 1_000 * (t + 1))); continue; }
    try { return JSON.parse(text); } catch { return { error: { message: `${r.status} ${text.slice(0, 120)}` } }; }
  }
}

/** The local copy's state before a step, laid over the real one. The real USDC code and precompiles stay. */
function overrides(i) {
  const out = {};
  for (const [address, v] of Object.entries(read(`exchange-${i}.json`))) {
    const a = address.toLowerCase();
    if (a.startsWith('0x18000000')) continue;
    const stateDiff = Object.fromEntries(Object.entries(v.storage ?? {}).map(([k, x]) => [word(k), word(x)]));
    if (a === USDC) out[a] = { stateDiff };
    else if (a === exchange.toLowerCase()) out[a] = { code: v.code, balance: `0x${BigInt(v.balance).toString(16)}`, stateDiff };
    else if (!v.code || v.code === '0x') out[a] = { balance: `0x${BigInt(v.balance).toString(16)}` };
  }
  return out;
}

/** The smallest gas limit the call succeeds with: what a wallet would be told to set. */
async function cost(s, i) {
  const state = overrides(i);
  state[s.from.toLowerCase()] = { balance: '0x56bc75e2d63100000' };
  const works = async (gas) => !(await rpc('eth_call', [{ from: s.from, to: exchange, data: s.data, gas: `0x${gas.toString(16)}` }, 'latest', state, { time: `0x${s.time.toString(16)}` }])).error;
  let [low, high] = [21_000, 16_777_216];
  const first = await rpc('eth_call', [{ from: s.from, to: exchange, data: s.data, gas: '0x1000000' }, 'latest', state, { time: `0x${s.time.toString(16)}` }]);
  if (first.error) { console.error(s.name, JSON.stringify(first.error).slice(0, 300)); return null; }
  while (high - low > Math.max(500, low / 200)) { const mid = Math.floor((low + high) / 2); if (await works(mid)) high = mid; else low = mid; }
  return high;
}

const line = (name, gas) => console.log(`${name.padEnd(44)} ${gas === null ? 'FAILED on Arc' : `${String(gas).padStart(10)}  ${(gas * GWEI / 1e9).toFixed(4)} USDC`}`);
const deploy = await rpc('eth_estimateGas', [{ from: '0x000000000000000000000000000000000000beef', data: create }, 'latest', { '0x000000000000000000000000000000000000beef': { balance: '0x56bc75e2d63100000' } }]);
line('deploy, once', deploy.result ? Number(deploy.result) : null);
const results = [];
let k = 0;
await Promise.all(Array.from({ length: 3 }, async () => { while (k < steps.length) { const i = k; k += 1; results[i] = await cost(steps[i], i); } }));
steps.forEach((s, i) => line(s.name, results[i]));
if (results.includes(null) || !deploy.result) process.exit(1);
