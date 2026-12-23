'use client';

import { startTransition, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { ArrowDownToLine, ArrowUpFromLine, Loader2 } from 'lucide-react';
import { Check, ChevronDown, Copy, LogOut, Wallet } from '@/components/ui/icons';
import WalletModal, { preloadWalletModal } from '@/components/wallet/LazyWalletModal';
import Button from '@/components/ui/Button';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { cx } from '@/components/ui/cx';
import { formatUsdc as formatUsdcLabel, usdcUnit } from '@/components/ui/format';
import { activeArcNetworkId } from '@/lib/arc-network';
import { formatUsdc, shortAddress } from '@/lib/account/format';
import { OPEN_SIGNIN_EVENT } from '@/lib/account/quote';
import { preloadAccountSdk } from '@/lib/account/sdk';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import Identicon from '@/components/ui/Identicon';
import { CHIP, MENU_SURFACE, ProfileButton } from '@/components/wallet/WalletMenuPanel';

// Sheets that open on a click load then, not with the page. Each renders nothing while closed, so they are mounted
// only when open, and opened inside startTransition so the page stays on screen while the code loads.
const loadSignInModal = () => import('./SignInModal');
const SignInModal = dynamic(loadSignInModal);
const DepositPanel = dynamic(() => import('./DepositPanel'));
const WithdrawPanel = dynamic(() => import('./WithdrawPanel'));

/** Sign-in needs the sheet and the Circle SDK; start both downloads as soon as the user heads for the button. */
const preloadSignIn = () => {
  void loadSignInModal().catch(() => {});
  preloadAccountSdk();
};

const chip = 'inline-flex h-10 items-center gap-2 rounded-full px-3.5 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta';
const row = 'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left text-sm font-medium text-ink-2 transition-colors duration-200 hover:bg-sunken hover:text-ink focus-visible:bg-sunken focus-visible:text-ink focus-visible:outline-none';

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
    <div className="flex flex-col gap-1">
      <ProfileButton address={address} onNavigate={onNavigate} />
      <div className="px-2.5 pb-3 pt-3">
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
    const openSignIn = () => { preloadSignIn(); startTransition(() => setSignInOpen(true)); };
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
        <button
          type="button"
          onPointerEnter={preloadWalletModal}
          onFocus={preloadWalletModal}
          onClick={() => startTransition(() => setWalletOpen(true))}
          className={cx(chip, 'border border-warning/50 text-warning hover:bg-warning/10')}
        >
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
          className={CHIP}
        >
          <span className="inline-flex h-8 w-8 items-center justify-center overflow-hidden rounded-full bg-select"><Identicon address={address} className="h-5 w-5" /></span>
          <span className="font-mono num">{balance === null ? '—' : `${formatUsdc(balance)} ${usdcUnit(activeArcNetworkId === 'testnet')}`}</span>
          <ChevronDown aria-hidden className={cx('h-3.5 w-3.5 text-ink-3 transition-transform duration-300', open && 'rotate-180')} />
        </button>
        {open && (
          <div role="dialog" aria-label="Account" className={MENU_SURFACE}>
            <AccountMenuPanel
              address={address}
              signedInWith={account.owner === 'passkey'
                ? 'Signed in with passkey'
                : `Signed in with wallet ${account.ownerAddress ? shortAddress(account.ownerAddress) : ''}`.trim()}
              balance={balance}
              copied={copied}
              onCopy={copy}
              onDeposit={() => { setOpen(false); startTransition(() => setPanel('deposit')); }}
              onWithdraw={() => { setOpen(false); startTransition(() => setPanel('withdraw')); }}
              onSignOut={() => { setOpen(false); void signOut(); }}
              onNavigate={() => setOpen(false)}
            />
          </div>
        )}
        {panel === 'deposit' && <DepositPanel isOpen onClose={() => setPanel(null)} />}
        {panel === 'withdraw' && <WithdrawPanel isOpen onClose={() => setPanel(null)} />}
      </div>
    );
  }

  return (
    <>
      <Button
        size="sm"
        onPointerEnter={preloadSignIn}
        onFocus={preloadSignIn}
        onClick={() => { preloadSignIn(); startTransition(() => setSignInOpen(true)); }}
      >
        Sign in
      </Button>
      {signInOpen && <SignInModal isOpen onClose={() => setSignInOpen(false)} />}
    </>
  );
}
