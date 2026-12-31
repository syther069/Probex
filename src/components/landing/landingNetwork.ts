import { usdcUnit } from '@/components/ui/format';
import type { NetworkId } from '@/lib/networks';
import { tradeNetwork } from '@/lib/trade-network';

/** What the home page says about the network the visitor has chosen. */
export type LandingNetwork = {
  /** Arc mainnet: orders of people are matched. False: the pools of the contracts. */
  exchange: boolean;
  testnet: boolean;
  name: string;
  currency: string;
  explorer: string;
  /** Probex passkey accounts work here. */
  accounts: boolean;
  guide: string;
};

export function landingNetwork(id: NetworkId): LandingNetwork {
  const { version, testnet, local, chain, explorer, accounts } = tradeNetwork(id);
  const exchange = version === 'exchange';
  return {
    exchange, testnet, explorer, accounts, currency: usdcUnit(testnet || local),
    name: id === 'mainnet' ? 'Arc mainnet' : chain.name,
    guide: exchange ? '/docs/arc-mainnet' : '/docs/first-trade',
  };
}
