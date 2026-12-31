import { createPublicClient, http } from 'viem';
import { Activity, Database, Shield } from 'lucide-react';
import { askExchange } from '@/lib/exchange/server';
import { readLimits, type LimitsNow } from '@/lib/exchange/limits';
import { amountText } from '@/lib/exchange/words';
import { networkSwitchOn } from '@/lib/network-selection';
import { getNetwork, pagesOpen } from '@/lib/networks';
import { serverRpcUrl } from '@/lib/networks-server';
import { formatCount } from '@/lib/status-labels';
import StatusCard from './StatusCard';

export type MainnetNow = { block: bigint | null; paused: boolean | null; limits: LimitsNow | null; server: boolean };

const PAUSED = [{ type: 'function', name: 'paused', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] }] as const;

/** Null while this site does not show mainnet. What cannot be read is null and never a guess. */
export async function readMainnetStatus(): Promise<MainnetNow | null> {
  const config = getNetwork('mainnet');
  const { exchange, chain } = config;
  if (!networkSwitchOn() || !pagesOpen(config) || !exchange) return null;
  const client = createPublicClient({ chain, transport: http(serverRpcUrl('mainnet'), { timeout: 8_000, retryCount: 1 }) });
  const [block, paused, limits, server] = await Promise.all([
    client.getBlockNumber().catch(() => null),
    client.readContract({ address: exchange, abi: PAUSED, functionName: 'paused' }).catch(() => null),
    readLimits(client, exchange).catch(() => null),
    askExchange('health').then(({ status }) => status === 200, () => false),
  ]);
  return { block, paused, limits, server };
}

export default function MainnetStatus({ status: { block, paused, limits, server } }: { status: MainnetNow }) {
  const full = limits !== null && limits.totalLocked >= limits.total;
  return (
    <section aria-labelledby="mainnet-status" className="space-y-4">
      <div>
        <h2 id="mainnet-status" className="text-xl font-semibold">Arc mainnet, with real USDC</h2>
        <p className="mt-1 text-sm text-ink-2">The exchange contract and the server that matches orders. The contract is new and no outside firm has audited it.</p>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <StatusCard title="Arc RPC" healthy={block !== null} value={block === null ? 'Unavailable' : `Block ${formatCount(block)}`} detail="Latest block of Arc mainnet." icon={<Activity size={18} />} />
        <StatusCard title="Exchange contract" healthy={paused === false} value={paused === null ? 'Unavailable' : paused ? 'Paused' : 'Taking matches'}
          detail={paused ? 'New matches are stopped. Results and payouts go on.' : `Address ${getNetwork('mainnet').exchange ?? 'not set'}`} icon={<Shield size={18} />} />
        <StatusCard title="Room in all markets" healthy={limits !== null && !full} value={limits === null ? 'Unavailable' : full ? 'Full' : `${amountText(limits.totalLocked, 'of')} ${amountText(limits.total, 'USDC')}`}
          detail={full ? 'All markets together have reached the limit of the contract. Selling still works.' : 'USDC in all bets now, and the limit of the contract.'} icon={<Database size={18} />} />
        <StatusCard title="Exchange server" healthy={server} value={server ? 'Answers' : 'Does not answer'}
          detail={server ? 'It keeps the waiting orders and sends matches to Arc.' : 'Nobody can place an order now. What you hold stays in the contract on Arc.'} icon={<Activity size={18} />} />
      </div>
    </section>
  );
}
