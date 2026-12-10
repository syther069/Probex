'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowDownToLine, ArrowUpFromLine, Check, ChevronDown, Copy, Loader2, LogOut, UserRound, Wallet } from 'lucide-react';
import WalletModal from '@/components/wallet/WalletModal';
import Button from '@/components/ui/Button';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { cx } from '@/components/ui/cx';
import { formatUsdc as formatUsdcLabel, usdcUnit } from '@/components/ui/format';
import { activeArcNetworkId } from '@/lib/arc-network';
import { formatUsdc, shortAddress } from '@/lib/account/format';
import { OPEN_SIGNIN_EVENT } from '@/lib/account/quote';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import DepositPanel from './DepositPanel';
import SignInModal from './SignInModal';
import WithdrawPanel from './WithdrawPanel';

const chip = 'inline-flex h-9 items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta';
const row = 'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-ink-2 hover:bg-sunken hover:text-ink focus-visible:bg-sunken focus-visible:text-ink focus-visible:outline-none';

/** Dropdown body for a signed-in account. Pure, so it can be rendered in tests. */
export function AccountMenuPanel({
  address, signedInWith, balance, copied, onCopy, onDeposit, onWithdraw, onSignOut, onNavigate,
}: {
  address: string;
  signedInWith: string;
  balance: bigint | null;
  copied: boolean;
  onCopy: () => void;
  onDeposit: () => void;
  onWithdraw: () => void;
  onSignOut: () => void;
  onNavigate: () => void;
}) {
  const testnet = activeArcNetworkId === 'testnet';
  return (
    <div className="flex w-[300px] flex-col">
      <div className="px-2.5 pb-3 pt-2">
        <p className="text-[13px] text-ink-3">Balance</p>
        <p className="mt-0.5 font-mono text-xl font-semibold text-ink num">
          {balance === null ? '—' : formatUsdcLabel(Number(balance) / 1e6, { test: testnet })}
        </p>
        {testnet && <p className="mt-1 text-xs text-ink-3">Test USDC on Arc Testnet. It has no real value.</p>}
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button size="sm" onClick={onDeposit}><ArrowDownToLine aria-hidden className="h-3.5 w-3.5" />Deposit</Button>
          <Button size="sm" variant="secondary" onClick={onWithdraw}><ArrowUpFromLine aria-hidden className="h-3.5 w-3.5" />Withdraw</Button>
        </div>
      </div>
      <div className="border-t border-rule px-2.5 py-2.5">
        <p className="text-[13px] text-ink-3">{signedInWith}</p>
        <div className="mt-1 flex items-start gap-2">
          <span className="min-w-0 flex-1 break-all font-mono text-xs leading-5 text-ink">{address}</span>
          <button
            type="button"
            onClick={onCopy}
            aria-label={copied ? 'Address copied' : 'Copy address'}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
          >
            {copied ? <Check aria-hidden className="h-3.5 w-3.5 text-success" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
      <div className="border-t border-rule p-1">
        <Link href="/profile" onClick={onNavigate} className={row}>
          <UserRound aria-hidden className="h-4 w-4" />
          Profile
        </Link>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-rule px-2.5 py-2.5">
        <span className="text-sm text-ink-2">Theme</span>
        <ThemeToggle />
      </div>
      <div className="border-t border-rule p-1">
        <button type="button" onClick={onSignOut} className={row}>
          <LogOut aria-hidden className="h-4 w-4" />
          Sign out
        </button>
      </div>
    </div>
  );
}

/** Header control shown instead of the plain wallet button when Probex accounts are enabled. */
export function AccountMenu() {
  const { status, account, address, balance, signOut } = useProbexAccount();
  const [signInOpen, setSignInOpen] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const [panel, setPanel] = useState<'deposit' | 'withdraw' | null>(null);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Trade, claim and dispute buttons ask for sign-in through this event when signed out.
  useEffect(() => {
    const openSignIn = () => setSignInOpen(true);
    window.addEventListener(OPEN_SIGNIN_EVENT, openSignIn);
    return () => window.removeEventListener(OPEN_SIGNIN_EVENT, openSignIn);
  }, []);

  if (status === 'restoring') {
    return (
      <button type="button" disabled className={cx(chip, 'border border-rule text-ink-2')}>
        <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
        Signing in…
      </button>
    );
  }

  if (status === 'read-only') {
    return (
      <>
        <button type="button" onClick={() => setWalletOpen(true)} className={cx(chip, 'border border-warning/50 text-warning hover:bg-warning/10')}>
          <Wallet aria-hidden className="h-4 w-4" />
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
      <div className="relative" ref={ref}>
        <button
          ref={trigger}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`Account ${shortAddress(address)}`}
          onClick={() => setOpen((v) => !v)}
          className={cx(chip, 'border border-rule text-ink hover:border-rule-strong hover:bg-sunken')}
        >
          <UserRound aria-hidden className="h-4 w-4 text-ink-3" />
          <span className="font-mono num">{balance === null ? '—' : `${formatUsdc(balance)} ${usdcUnit(activeArcNetworkId === 'testnet')}`}</span>
          <ChevronDown aria-hidden className={cx('h-3.5 w-3.5 text-ink-3 transition-transform duration-150', open && 'rotate-180')} />
        </button>
        {open && (
          <div className="absolute right-0 top-11 z-50 rounded-xl border border-rule bg-panel p-1.5 shadow-card animate-[overlay-in_160ms_cubic-bezier(0.22,1,0.36,1)]">
            <AccountMenuPanel
              address={address}
              signedInWith={account.owner === 'passkey'
                ? 'Signed in with passkey'
                : `Signed in with wallet ${account.ownerAddress ? shortAddress(account.ownerAddress) : ''}`.trim()}
              balance={balance}
              copied={copied}
              onCopy={copy}
              onDeposit={() => { setOpen(false); setPanel('deposit'); }}
              onWithdraw={() => { setOpen(false); setPanel('withdraw'); }}
              onSignOut={() => { setOpen(false); void signOut(); }}
              onNavigate={() => setOpen(false)}
            />
          </div>
        )}
        <DepositPanel isOpen={panel === 'deposit'} onClose={() => setPanel(null)} />
        <WithdrawPanel isOpen={panel === 'withdraw'} onClose={() => setPanel(null)} />
      </div>
    );
  }

  return (
    <>
      <Button size="sm" onClick={() => setSignInOpen(true)}>Sign in</Button>
      <SignInModal isOpen={signInOpen} onClose={() => setSignInOpen(false)} />
    </>
  );
}
