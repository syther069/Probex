'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useAccount } from 'wagmi';
import toast from 'react-hot-toast';
import { Plus } from 'lucide-react';
import Button from '@/components/ui/Button';
import { useRouteTheme } from '@/components/ui/useTheme';
import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';
import { useArcUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useUnclaimedWinnings } from '@/hooks/useUnclaimedWinnings';
import { useFundUSDCModalLoader } from '@/hooks/useFundUSDCModalLoader';
import { useWalletNetwork } from '@/components/network/TradeNetwork';
import { BRIDGE_ENABLED } from '@/lib/links';
import { buildNetwork } from '@/lib/network-selection';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import MarketSearch from './MarketSearch';
import MoreMenu from './MoreMenu';
import LandingHeader from './LandingHeader';
import { AppTopBarView, NAV_PRIMARY, topBarVariant } from './AppTopBarView';
import { usdcUnit } from '@/components/ui/format';
import { receivedAmount, type OwnedBalance } from '@/lib/received-amount';

export function TopBarActions() {
  const { address, isConnected } = useAccount();
  const probex = useProbexAccount();
  const walletNet = useWalletNetwork();
  // The bridge sends USDC to the build network's chain only.
  const canBridge = BRIDGE_ENABLED && walletNet.id === buildNetwork();
  const { display: usdcBalance, refetch: refetchUsdc } = useArcUsdcBalance(address);
  const [fundingOpen, setFundingOpen] = useState(false);
  const { FundUSDCModal, loadFundUSDCModal } = useFundUSDCModalLoader();

  const previous = useRef<OwnedBalance | null>(null);
  useEffect(() => {
    if (usdcBalance == null) return;
    const amount = parseFloat(usdcBalance);
    if (!Number.isFinite(amount)) return;
    const current = { owner: `${walletNet.id}:${address ?? ''}`, amount };
    const received = receivedAmount(previous.current, current);
    if (received !== null) toast.success(`Received ${received.toFixed(2)} ${usdcUnit(walletNet.testnet)}`);
    previous.current = current;
  }, [usdcBalance, address, walletNet.id, walletNet.testnet]);

  return (
    <>
      {canBridge && <Button
        variant="secondary"
        size="sm"
        className="hidden md:inline-flex"
        title="Bridge USDC to Arc with Circle CCTP"
        onClick={async () => { await loadFundUSDCModal(); setFundingOpen(true); }}
      >
        <Plus aria-hidden className="h-3.5 w-3.5" />
        Bridge USDC
      </Button>}
      {isConnected && !walletNet.accounts && (
        <span className="hidden h-9 items-center rounded-lg border border-rule px-3 font-mono text-sm text-ink num md:inline-flex">
          {usdcBalance ?? '—'} USDC
        </span>
      )}
      <ConnectWalletButton />
      {fundingOpen && FundUSDCModal && (
        <FundUSDCModal
          isOpen
          onClose={() => setFundingOpen(false)}
          recipient={walletNet.accounts ? probex.address ?? undefined : undefined}
          onFunded={async () => { await refetchUsdc(); await probex.refreshBalance(); }}
        />
      )}
    </>
  );
}

/** Site header, on every page including docs. */
export default function AppTopBar() {
  useRouteTheme();
  const pathname = usePathname() ?? '/';
  if (pathname === '/') return <LandingHeader />;
  return <SiteNavigation pathname={pathname} />;
}

function SiteNavigation({ pathname }: { pathname: string }) {
  const unclaimed = useUnclaimedWinnings();
  const variant = topBarVariant(pathname);
  return (
    <AppTopBarView
      pathname={pathname}
      variant={variant}
      badges={{ '/portfolio': unclaimed > 0 ? String(unclaimed) : undefined }}
      search={<MarketSearch className={variant === 'app' ? 'hidden w-full max-w-sm lg:inline-flex' : 'hidden'} />}
      more={<MoreMenu />}
      actions={<>
        {variant === 'app' && <TopBarActions />}
        {variant === 'marketing' && <span className="hidden sm:inline-flex"><ConnectWalletButton /></span>}
        <span className="md:hidden"><MoreMenu compact extra={NAV_PRIMARY.slice(2).map(i => ({ label: i.name, href: i.href }))} /></span>
      </>}
    />
  );
}
