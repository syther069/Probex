'use client';

import Button from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import { shortAddress } from '@/lib/account/format';

/**
 * A wallet with nothing to list, after a complete read. It names the wallet, because the usual reason is that the trades were
 * made with another one. `olderPools`: stakes from the first version, or null while they are not known; "no trades" without
 * a limit is said only when there are none of those either.
 */
export function NoTrades({ address, network, usingAccount, hasHistory, olderPools }: {
  address: string; network: string; usingAccount: boolean;
  /** V3 has positions only, so it cannot say that nothing was ever traded. */
  hasHistory: boolean;
  olderPools: number | null;
}) {
  const nothing = !hasHistory ? 'no positions' : olderPools === 0 ? 'no trades' : 'no trades in the current markets';
  return (
    <EmptyState
      title={`${shortAddress(address)} has ${nothing} on ${network}`}
      body={`${olderPools ? 'Its stakes in older pool markets are further down this page. ' : ''}${usingAccount
        ? 'If you traded with another account or wallet, sign in with that one.'
        : 'If you traded with another wallet, switch to it in your wallet app.'}`}
      action={<Button variant="secondary" href="/markets">Browse markets</Button>}
    />
  );
}

/** Nothing to list, but not everything could be read: that is not "no trades". */
export function NotAllRead({ address, onRetry, busy }: { address: string; onRetry: () => void; busy: boolean }) {
  return (
    <EmptyState
      title="Some markets could not be read"
      body={`Arc did not answer for all of them just now, so what ${shortAddress(address)} holds or traded may be missing here. Nothing is lost.`}
      action={<Button variant="secondary" onClick={onRetry} disabled={busy} loading={busy}>Try again</Button>}
    />
  );
}
