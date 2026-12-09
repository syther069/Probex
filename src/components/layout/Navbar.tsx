'use client';

import { tradingDesign } from '@/components/layout/TradingDesign';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAccount } from 'wagmi';
import ConnectWalletButton from '../wallet/ConnectWalletButton';
import { useArcUsdcBalance } from '@/hooks/useArcUsdcBalance';
import Image from 'next/image';
import { Bell, Menu, X, Plus } from 'lucide-react';
import { useUnclaimedWinnings } from '@/hooks/useUnclaimedWinnings';
import toast from 'react-hot-toast';
import { useFundUSDCModalLoader } from '@/hooks/useFundUSDCModalLoader';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { useProbexAccount } from '@/lib/account/useProbexAccount';

export default function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const { address, isConnected } = useAccount();
  const probex = useProbexAccount();
  const unclaimedCount = useUnclaimedWinnings();
  const { display: usdcBalance, refetch: refetchUsdc } = useArcUsdcBalance(address);

  const prevBalanceRef = useRef<number | null>(null);
  useEffect(() => {
    if (usdcBalance == null) return;
    const currentBal = parseFloat(usdcBalance);
    if (!Number.isFinite(currentBal)) return;
    if (prevBalanceRef.current !== null && currentBal > prevBalanceRef.current) {
      const diff = currentBal - prevBalanceRef.current;
      if (diff > 0.01) {
        toast.success(`Received ${diff.toFixed(2)} USDC!`);
      }
    }
    prevBalanceRef.current = currentBal;
  }, [usdcBalance]);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [fundingOpen, setFundingOpen] = useState(false);
  const { FundUSDCModal, loadFundUSDCModal } = useFundUSDCModalLoader();

  const openFunding = async () => {
    await loadFundUSDCModal();
    setFundingOpen(true);
  };

  if (pathname.startsWith('/docs')) return null;

  const navLinks = [
    { name: 'Markets', href: '/markets' },
    { name: 'Portfolio', href: '/portfolio' },
    { name: 'Analytics', href: '/analytics' },
    { name: 'AI Leaderboard', href: '/ai-leaderboard' },
    { name: 'Profile', href: '/profile' },
    { name: 'Docs', href: '/docs' },
  ];
  return (
    <header className={`${tradingDesign} fixed top-[var(--banner-offset,0px)] w-full z-50 bg-[#131313] border-b border-[#403947] shadow-2xl shadow-black/40`}>
      <div className="flex justify-between items-center h-16 px-4 lg:px-8 w-full">
        {/* Left: Logo + Nav */}
        <div className="flex items-center gap-6">
          <Link href="/" className="flex items-center gap-2">
            <Image src="/logo.webp" alt="Probex Logo" width={32} height={32} className="w-8 h-8 object-contain" />
            <span className="font-[family-name:var(--font-hanken)] text-xl font-bold tracking-tight text-[#f1eef4]">
              Probex
            </span>
          </Link>

          <nav aria-label="Primary navigation" className={`${['/markets', '/portfolio', '/analytics', '/profile'].some(route => pathname === route || pathname.startsWith(`${route}/`)) ? 'hidden' : 'hidden lg:flex'} items-center gap-5`}>
            {navLinks.map((link) => {
              const isActive =
                pathname === link.href ||
                (pathname.startsWith(link.href) && link.href !== '/');
              return (
                <Link
                  key={link.name}
                  href={link.href}
                  className={`text-sm font-medium transition-colors py-5 border-b-2 ${isActive
                      ? 'text-[#ddb7ff] border-[#ddb7ff]'
                      : 'text-[#b0abb5] hover:text-[#f1eef4] border-transparent'
                    }`}
                >
                  {link.name}
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Right: Icons, Wallet */}
        <div className="hidden lg:flex items-center gap-6">



          <div className="flex items-center gap-3">
            <button
              onClick={() => { void openFunding(); }}
              className="flex min-h-[38px] items-center gap-1.5 rounded-full border border-[#ddb7ff]/30 bg-[#ddb7ff]/10 hover:bg-[#ddb7ff]/20 px-3.5 py-1.5 text-xs font-semibold text-[#ddb7ff] transition-all hover:scale-105 active:scale-95 shadow-[0_0_12px_rgba(221,183,255,0.15)]"
              title="Bridge USDC via Circle CCTP"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Bridge USDC</span>
            </button>
            {isConnected && !ACCOUNTS_ENABLED && (
              <div className="flex items-center gap-2 bg-[#1c1b1b] px-3 py-1.5 rounded-lg border border-[#403947]">
                <span className="text-sm font-[family-name:var(--font-jetbrains-mono)] text-[#f1eef4]">
                  {usdcBalance ?? '…'} USDC
                </span>
              </div>
            )}
            <div className="opacity-90 hover:opacity-100 transition-opacity">
              <ConnectWalletButton />
            </div>
          </div>
        </div>

        {/* Mobile toggle */}
        <button
          aria-label={mobileMenuOpen ? 'Close navigation' : 'Open navigation'}
          aria-expanded={mobileMenuOpen}
          aria-controls="mobile-navigation"
          className="lg:hidden min-w-[44px] min-h-[44px] flex items-center justify-center text-[#b0abb5] hover:text-[#f1eef4] transition-colors"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
        >
          {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
        </button>
      </div>

      {/* Mobile dropdown */}
      {mobileMenuOpen && (
        <div id="mobile-navigation" className="lg:hidden max-h-[calc(100dvh-144px)] overflow-y-auto absolute top-16 left-0 w-full bg-[#1c1b1b] border-b border-[#403947] p-4 shadow-2xl">
          <nav className="flex flex-col gap-1 mb-6">
            {navLinks.map((link) => (
              <Link
                key={link.name}
                href={link.href}
                onClick={() => setMobileMenuOpen(false)}
                className={`p-3 rounded-lg text-sm font-medium font-[family-name:var(--font-jetbrains-mono)] uppercase tracking-wider ${pathname === link.href ||
                    (pathname.startsWith(link.href) && link.href !== '/')
                    ? 'bg-[#ddb7ff]/10 text-[#ddb7ff]'
                    : 'text-[#b0abb5]'
                  }`}
              >
                {link.name}
              </Link>
            ))}
          </nav>
          <div className="flex justify-center w-full">
            <ConnectWalletButton />
          </div>
        </div>
      )}
      {fundingOpen && FundUSDCModal && (
        <FundUSDCModal
          isOpen
          onClose={() => setFundingOpen(false)}
          recipient={ACCOUNTS_ENABLED ? probex.address ?? undefined : undefined}
          onFunded={async () => { await refetchUsdc(); await probex.refreshBalance(); }}
        />
      )}
    </header>
  );
}
