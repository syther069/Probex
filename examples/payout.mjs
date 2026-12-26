/**
 * What a trade really pays, asked from the router: the same quote the website shows. It sends nothing.
 *
 *   npm run example:payout -- <market address> <YES or NO> <USDC>
 *   npm run example:payout -- 0x23919031D25A577766642370790F59aed329D28A YES 10
 */
import { formatUnits, isAddress, parseUnits } from 'viem';
import { client, router, routerAbi } from './arc.mjs';

const [market, side, amount] = process.argv.slice(2);
if (!isAddress(market ?? '') || !['YES', 'NO'].includes(side) || !(Number(amount) > 0)) {
  console.error('Usage: npm run example:payout -- <market address> <YES or NO> <USDC>\nGet an address with: npm run example:markets');
  process.exit(1);
}

const [, tokens] = await client.readContract({ address: router, abi: routerAbi, functionName: 'quoteBuy', args: [market, side === 'YES', parseUnits(amount, 6)] });
const pays = Number(formatUnits(tokens, 6));
console.log(`${amount} USDC on ${side} buys ${pays.toFixed(2)} shares.`);
console.log(`If ${side} wins they pay ${pays.toFixed(2)} USDC (${(pays / Number(amount)).toFixed(2)}x). If not, you lose the ${amount} USDC.`);
console.log(`Average price: ${((Number(amount) / pays) * 100).toFixed(1)}¢ a share, all trading fees included.`);
