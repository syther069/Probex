'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Loader2, LogOut, UserRound, Wallet } from 'lucide-react';
import { tradingDesign } from '@/components/layout/TradingDesign';
import WalletModal from '@/components/wallet/WalletModal';
import { formatUsdc, shortAddress } from '@/lib/account/format';
import { OPEN_SIGNIN_EVENT } from '@/lib/account/quote';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import DepositPanel from './DepositPanel';
import SignInModal from './SignInModal';
import WithdrawPanel from './WithdrawPanel';

const pill = `${tradingDesign} flex min-h-[44px] items-center justify-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-all duration-[140ms] focus:outline-none focus:ring-2 focus:ring-[#ddb7ff]/50 focus:ring-offset-2 focus:ring-offset-[#131313]`;

/** Header control shown instead of the plain wallet button when Probex accounts are enabled. */
export function AccountMenu() {
  const { status, account, address, balance, signOut } = useProbexAccount();
  const [signInOpen, setSignInOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<'deposit' | 'withdraw' | null>(null);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  // Trade, claim and dispute buttons ask for sign-in through this event when signed out.
  useEffect(() => {
    const openSignIn = () => setSignInOpen(true);
    window.addEventListener(OPEN_SIGNIN_EVENT, openSignIn);
    return () => window.removeEventListener(OPEN_SIGNIN_EVENT, openSignIn);
  }, []);

  if (status === 'restoring') {
    return (
      <button type="button" disabled className={`${pill} border border-[#ddb7ff]/30 bg-[#1c1b1b] text-[#ddb7ff] opacity-80`}>
        <Loader2 size={16} className="animate-spin" />
        Signing in…
      </button>
    );
  }

  if (status === 'read-only') {
    return (
      <>
        <button type="button" onClick={() => setWalletOpen(true)} className={`${pill} border border-[#f2c66d]/40 bg-[#f2c66d]/10 text-[#f2c66d] hover:bg-[#f2c66d]/20`}>
          <Wallet size={16} />
          Reconnect wallet
        </button>
        <WalletModal isOpen={walletOpen} onClose={() => setWalletOpen(false)} />
      </>
    );
  }

  if (status === 'signed-in' && address && account) {
    const copy = () => {
      void navigator.clipboard.writeText(address).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      });
    };
    return (
      <div className={`${tradingDesign} relative`} ref={ref}>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={`${pill} border border-[#403947] bg-[#1c1b1b] px-3 text-[#f1eef4] hover:border-[#ddb7ff]/40 hover:bg-[#252229]`}
        >
          <UserRound size={16} className="text-[#4fdbc8]" />
          <span className="font-mono font-bold">{balance === null ? '…' : `${formatUsdc(balance)} USDC`}</span>
          <ChevronDown size={15} className={`text-[#b0abb5] transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {open && (
          <div className="absolute right-0 top-[50px] z-50 flex w-[280px] flex-col overflow-hidden rounded-[20px] border border-[#403947] bg-[#252229]/95 text-[#f1eef4] shadow-[0_20px_50px_rgba(0,0,0,0.8)] backdrop-blur-xl">
            <button type="button" onClick={copy} className="flex w-full items-center justify-between border-b border-white/[0.08] p-4 text-left hover:bg-white/[0.04]">
              <span className="mr-2 min-w-0">
                <span className="block font-mono text-[13px] uppercase tracking-wider text-[#b0abb5]">Probex account</span>
                <span className="mt-0.5 block truncate font-mono text-xs">{address}</span>
              </span>
              {copied ? <Check size={15} className="shrink-0 text-[#4fdbc8]" /> : <Copy size={15} className="shrink-0 text-[#b0abb5]" />}
            </button>
            <div className="flex border-b border-white/[0.08]">
              <button type="button" onClick={() => { setOpen(false); setPanel('deposit'); }} className="flex-1 p-4 text-sm font-semibold hover:bg-white/[0.04]">Deposit</button>
              <button type="button" onClick={() => { setOpen(false); setPanel('withdraw'); }} className="flex-1 border-l border-white/[0.08] p-4 text-sm font-semibold hover:bg-white/[0.04]">Withdraw</button>
            </div>
            <p className="border-b border-white/[0.08] p-4 text-xs text-[#b0abb5]">
              {account.owner === 'passkey'
                ? 'Signed in with passkey'
                : `Signed in with wallet ${account.ownerAddress ? shortAddress(account.ownerAddress) : ''}`}
            </p>
            <button
              type="button"
              onClick={() => { setOpen(false); void signOut(); }}
              className="flex w-full items-center gap-2.5 p-4 text-left text-[#ffb4ab] hover:bg-[#ffb4ab]/10"
            >
              <LogOut size={16} />
              <span className="text-sm font-semibold">Sign out</span>
            </button>
          </div>
        )}
        <DepositPanel isOpen={panel === 'deposit'} onClose={() => setPanel(null)} />
        <WithdrawPanel isOpen={panel === 'withdraw'} onClose={() => setPanel(null)} />
      </div>
    );
  }

  return (
    <>
      <button type="button" onClick={() => setSignInOpen(true)} className={`${pill} border border-white/[0.12] bg-[#ddb7ff] text-[#240b35] hover:bg-[#ddb7ff]/90`}>
        Sign in
      </button>
      <SignInModal isOpen={signInOpen} onClose={() => setSignInOpen(false)} />
    </>
  );
}
