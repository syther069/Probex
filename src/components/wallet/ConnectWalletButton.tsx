'use client';

import React, { useState, useRef, useEffect } from 'react';
import { Wallet, ChevronDown, LogOut, AlertTriangle, Loader2, Copy, Check, ShieldCheck } from 'lucide-react';
import { useWallet } from '@/hooks/useWallet';
import { arcChain } from '@/lib/contracts';
import WalletModal from './WalletModal';
import { useFundUSDCModalLoader } from '@/hooks/useFundUSDCModalLoader';
import { formatUnits } from 'viem';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { AccountMenu } from '@/components/account/AccountMenu';

/** With Probex accounts on, the header shows the account control; otherwise the plain wallet button, unchanged. */
export default function ConnectWalletButton() {
  return ACCOUNTS_ENABLED ? <AccountMenu /> : <WalletConnectButton />;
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
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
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
    return <div className="h-[42px] w-[148px] rounded-full bg-sunken border border-rule animate-pulse" />;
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
        onClick={() => switchChain({ chainId: arcChain.id })}
        className="flex min-h-[36px] items-center justify-center gap-2 rounded-lg border border-warning/40 bg-warning/10 px-4 py-1.5 text-sm font-semibold text-warning transition-all duration-[140ms] hover:bg-warning/20 hover:border-warning/60 shadow-card"
      >
        <AlertTriangle size={16} className="text-warning" />
        Wrong Network
      </button>
    );
  }

  // STATE 3: Connected — show dropdown trigger
  if (isConnected && shortAddress) {
    return (
      <>
      <div className="relative" ref={dropdownRef}>
        <button 
          onClick={() => setIsDropdownOpen(!isDropdownOpen)}
          className="group flex min-h-[36px] items-center justify-center gap-2 rounded-lg border border-rule bg-panel hover:bg-sunken hover:border-mark/40 px-3 py-1.5 text-ink transition-all duration-[140ms] focus:outline-none focus:ring-2 focus:ring-cta/50 focus:ring-offset-2 focus:ring-offset-page shadow-lg"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-success/15 border border-success/30 text-success">
            <ShieldCheck size={14} />
          </span>
          <span className="pr-1 text-sm font-mono font-bold text-ink group-hover:text-ink transition-colors">
            {shortAddress}
          </span>
          <ChevronDown size={15} className={`text-ink-2 transition-transform duration-[140ms] ${isDropdownOpen ? 'rotate-180 text-ink' : 'group-hover:text-ink'}`} />
        </button>

        {isDropdownOpen && (
          <div className="absolute right-0 top-[50px] z-50 flex w-[280px] flex-col overflow-hidden rounded-[20px] border border-rule bg-sunken/95 backdrop-blur-xl shadow-card text-ink animate-in fade-in zoom-in-95 duration-[140ms]">
            {/* Full address (copyable) */}
            <button
              onClick={handleCopyAddress}
              className="group flex w-full items-center justify-between border-b border-rule p-4 text-left transition-colors hover:bg-sunken"
            >
              <div className="flex flex-col min-w-0 mr-2">
                <span className="text-[13px] font-mono uppercase tracking-wider text-ink-2">Connected Account</span>
                <span className="truncate font-mono text-xs text-ink group-hover:text-ink transition-colors mt-0.5">
                  {address}
                </span>
              </div>
              {showCopied
                ? <Check size={15} className="shrink-0 text-success" />
                : <Copy size={15} className="shrink-0 text-ink-2 transition-colors group-hover:text-ink" />
              }
            </button>

            {/* Network */}
            <div className="border-b border-rule p-4 flex items-center justify-between">
              <div>
                <span className="mb-1 block font-mono text-[13px] uppercase tracking-wider text-ink-2">Network</span>
                <div className="flex items-center gap-2">
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-ink-3"></span>
                  <span className="text-sm font-semibold text-ink">{arcChain.name}</span>
                </div>
              </div>
              <span className="rounded-full bg-sunken border border-rule px-2 py-0.5 font-mono text-[13px] text-ink-2">{arcChain.id}</span>
            </div>

            {/* Balance */}
            {balance && (
              <div className="border-b border-rule p-4">
                <span className="mb-1 block font-mono text-[13px] uppercase tracking-wider text-ink-2">Native Balance</span>
                <div className="flex items-center justify-between text-sm font-semibold text-ink">
                  <span className="font-mono">{Number(formatUnits(balance.value, balance.decimals)).toFixed(4)} {balance.symbol}</span>
                  <button
                    onClick={() => {
                      setIsDropdownOpen(false);
                      void loadFundUSDCModal().then(() => setIsFundModalOpen(true));
                    }}
                    className="rounded-full bg-cta/15 hover:bg-cta/25 border border-mark/30 px-2.5 py-1 text-[13px] font-mono font-bold uppercase tracking-wider text-mark transition-all"
                  >
                    Get USDC
                  </button>
                </div>
              </div>
            )}

            {/* Disconnect */}
            <button 
              onClick={() => {
                disconnect();
                setIsDropdownOpen(false);
              }}
              className="flex w-full items-center gap-2.5 p-4 text-left text-danger transition-colors hover:bg-danger/10 hover:text-danger"
            >
              <LogOut size={16} />
              <span className="text-sm font-semibold">Disconnect</span>
            </button>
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
      <button 
        onClick={() => setIsModalOpen(true)}
        className="group relative flex min-h-[36px] items-center justify-center gap-2 rounded-lg border border-rule bg-cta px-4 py-2.5 text-on-cta transition-all duration-[140ms] hover:bg-cta/90 hover:border-mark/50 hover:shadow-card focus:outline-none focus:ring-2 focus:ring-cta/50 focus:ring-offset-2 focus:ring-offset-page disabled:pointer-events-none disabled:opacity-50"
      >
        <span className="text-sm font-semibold tracking-tight text-on-cta transition-colors">
          Connect wallet
        </span>
        <Wallet size={15} className="text-on-cta transition-transform duration-[140ms]" />
      </button>

      <WalletModal 
        isOpen={isModalOpen} 
        onClose={() => setIsModalOpen(false)} 
      />
    </>
  );
}
