'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { Wallet, ChevronDown, TriangleAlert } from '@/components/ui/icons';
import Identicon from '@/components/ui/Identicon';
import { buttonClasses } from '@/components/ui/Button';
import { CHIP, MENU_SURFACE, WalletMenuPanel } from './WalletMenuPanel';
import { useWallet } from '@/hooks/useWallet';
import { useWalletNetwork } from '@/components/network/TradeNetwork';
import { BRIDGE_ENABLED, FAUCET_URL } from '@/lib/links';
import { buildNetwork } from '@/lib/network-selection';
import WalletModal from './WalletModal';
import { useFundUSDCModalLoader } from '@/hooks/useFundUSDCModalLoader';
import { formatUnits } from 'viem';
import { AccountMenu } from '@/components/account/AccountMenu';

/** Where Probex accounts work, the header shows the account control; otherwise the plain wallet button. */
export default function ConnectWalletButton() {
  return useWalletNetwork().accounts ? <AccountMenu /> : <WalletConnectButton />;
}

function WalletConnectButton() {
  const { 
    mounted,
    address,
    isConnected, 
    isWrongNetwork, 
    shortAddress, 
    balance, 
    disconnect, 
    switchChain,
    connectStatus
  } = useWallet();

  const walletNet = useWalletNetwork();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isFundModalOpen, setIsFundModalOpen] = useState(false);
  const { FundUSDCModal, loadFundUSDCModal } = useFundUSDCModalLoader();
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [showCopied, setShowCopied] = useState(false);
  
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setIsDropdownOpen(false); };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, []);

  const handleCopyAddress = () => {
    if (!address) return;
    navigator.clipboard.writeText(address).then(() => {
      setShowCopied(true);
      setTimeout(() => setShowCopied(false), 2000);
    });
  };

  // Skeleton while hydrating
  if (!mounted) {
    return <div className="h-10 w-[148px] animate-pulse rounded-full border border-rule bg-sunken" />;
  }

  // STATE 2: Connecting
  if (connectStatus === 'pending') {
    return (
      <button 
        disabled
        className="flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-rule bg-panel px-4 py-1.5 text-sm font-semibold text-mark opacity-80 pointer-events-none transition-all duration-[140ms] shadow-card"
      >
        <Loader2 size={16} className="animate-spin text-mark" />
        Connecting...
      </button>
    );
  }

  // STATE 4: Wrong Network
  if (isWrongNetwork) {
    return (
      <button 
        onClick={() => switchChain({ chainId: walletNet.chain.id })}
        className="flex min-h-[36px] items-center justify-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-4 py-1.5 text-sm font-semibold text-warning transition-all duration-[140ms] hover:bg-warning/20 hover:border-warning/60 shadow-card"
      >
        <TriangleAlert size={16} className="text-warning" />
        Wrong Network
      </button>
    );
  }

  // STATE 3: Connected — wallet chip with the account dropdown
  if (isConnected && shortAddress && address) {
    return (
      <>
      <div className="relative" ref={dropdownRef}>
        <button
          type="button"
          aria-haspopup="dialog"
          aria-expanded={isDropdownOpen}
          aria-label={`Wallet ${shortAddress}`}
          onClick={() => setIsDropdownOpen(!isDropdownOpen)}
          className={CHIP}
        >
          <span className="inline-flex h-8 w-8 items-center justify-center overflow-hidden rounded-full bg-select">
            <Identicon address={address} className="h-5 w-5" />
          </span>
          <span className="font-mono num">{shortAddress}</span>
          <ChevronDown size={15} aria-hidden className={`text-ink-3 transition-transform duration-300 ${isDropdownOpen ? 'rotate-180' : ''}`} />
        </button>

        {isDropdownOpen && (
          <div role="dialog" aria-label="Wallet" className={MENU_SURFACE}>
            <WalletMenuPanel
              address={address}
              network={walletNet.chain.name}
              balance={balance ? `${Number(formatUnits(balance.value, balance.decimals)).toFixed(4)} ${balance.symbol}` : null}
              copied={showCopied}
              onCopy={handleCopyAddress}
              // The bridge sends USDC to the build network's chain only.
              getUsdcHref={!BRIDGE_ENABLED && walletNet.testnet ? FAUCET_URL : undefined}
              onGetUsdc={!BRIDGE_ENABLED || walletNet.id !== buildNetwork() ? undefined : () => {
                setIsDropdownOpen(false);
                void loadFundUSDCModal().then(() => setIsFundModalOpen(true));
              }}
              onDisconnect={() => { disconnect(); setIsDropdownOpen(false); }}
              onNavigate={() => setIsDropdownOpen(false)}
            />
          </div>
        )}
      </div>
      {isFundModalOpen && FundUSDCModal && <FundUSDCModal
        isOpen={isFundModalOpen}
        onClose={() => setIsFundModalOpen(false)}
      />}
      </>
    );
  }

  // STATE 1: Not connected
  return (
    <>
      <button type="button" onClick={() => setIsModalOpen(true)} className={buttonClasses('primary', 'md')}>
        <Wallet size={15} aria-hidden strokeWidth={1.8} />
        Connect wallet
      </button>

      <WalletModal 
        isOpen={isModalOpen} 
        onClose={() => setIsModalOpen(false)} 
      />
    </>
  );
}
