/**
 * Lists every Probex market straight from Arc: its question, price and state.
 *
 *   npm run example:markets
 */
import { hexToString } from 'viem';
import { ammAbi, client, factory, factoryAbi, marketAbi } from './arc.mjs';

const read = (address, abi, functionName) => client.readContract({ address, abi, functionName });
const OUTCOME = ['no result', 'YES', 'NO'];

const markets = await read(factory, factoryAbi, 'allMarkets');
console.log(`${markets.length} markets on Arc Testnet\n`);

for (const address of markets) {
  const [data, closes, open, state, outcome, amm] = await Promise.all(
    ['ancillaryData', 'closeTime', 'tradingOpen', 'marketState', 'outcome', 'amm'].map((name) => read(address, marketAbi, name)),
  );
  const { question } = JSON.parse(hexToString(data));
  // The scarcer side costs more, so the chance of YES is the share of NO in the pool.
  const [yes, no] = await read(amm, ammAbi, 'reserves');
  const price = yes + no > 0n ? Math.round((Number(no) / Number(yes + no)) * 100) : null;
  const status = open ? `YES ${price}¢ · NO ${100 - price}¢` : state === 2 ? `final: ${OUTCOME[outcome]}` : state === 3 ? 'voided' : 'closed, waiting for the result';
  console.log(`${question}\n  ${status} · closes ${new Date(Number(closes) * 1000).toISOString().slice(0, 16)}Z\n  ${address}\n`);
}
