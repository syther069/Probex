'use client';

import { useState } from 'react';
import type { Address } from 'viem';
import { useAccount } from 'wagmi';
import Button from '@/components/ui/Button';
import { claimLabel, useMarketClaim } from '@/hooks/useMarketClaim';
import { useOwnWallet, usePortfolio } from '@/hooks/usePortfolio';
import { shortAddress } from '@/lib/account/format';
import { formatNumber } from '@/lib/format-time';

/**
 * On the market page of a visitor with a Probex account: the shares their own wallet bought here by itself, with the one
 * thing that can be done with them now. The rest of the page is about the account.
 */
export default function WalletShares({ marketId, marketAddress, onSell }: { marketId: string; marketAddress: Address; onSell: () => void }) {
  const own = useOwnWallet();
  const connected = useAccount().address !== undefined;
  const position = usePortfolio(own).data?.positions.find((p) => p.marketId === marketId);
  const claims = useMarketClaim({ wallet: true });
  const [claiming, setClaiming] = useState(false);
  if (!own || !position) return null;

  const held = (['yes', 'no'] as const).flatMap((side) => (position[side]
    ? [`${formatNumber(Number(position[side].tokensRaw) / 1e6, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${side.toUpperCase()}`] : []));
  const claim = position.claim;
  const onClaim = async () => {
    if (claims.wrongNetwork) { claims.switchNetwork(); return; }
    setClaiming(true);
    await claims.claim({ marketId, marketAddress, claim: claim! });
    setClaiming(false);
  };
  return (
    <div className="space-y-3 rounded-2xl border border-rule bg-sunken/60 p-4 text-sm text-ink-2">
      <p>{`Your wallet ${shortAddress(own)} holds ${held.join(' and ')} here, outside your Probex account.`}</p>
      {!connected ? <p className="text-warning">Reconnect this wallet to sell or claim.</p>
        : claim ? (
          <Button className="w-full" onClick={() => void onClaim()} disabled={claiming || (!claims.ready && !claims.wrongNetwork)} loading={claiming}>
            {claims.wrongNetwork ? `Switch to ${claims.networkName} to claim` : claimLabel(claim)}
          </Button>
        ) : position.stage === 'trading' ? <Button variant="secondary" className="w-full" onClick={onSell}>Sell from this wallet</Button> : null}
    </div>
  );
}
