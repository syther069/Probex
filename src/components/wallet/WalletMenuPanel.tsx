import Link from 'next/link';
import { Check, ChevronRight, Copy, LogOut, Plus, User, Wallet } from '@/components/ui/icons';
import Identicon from '@/components/ui/Identicon';
import { cx } from '@/components/ui/cx';

/** Shared look for the header wallet and account dropdowns (Notara-style popover). */
export const MENU_SURFACE = 'anim-menu absolute right-0 top-[calc(100%+10px)] z-50 w-[min(92vw,320px)] rounded-2xl border border-rule bg-panel p-2 text-ink shadow-pop dark:shadow-none';
export const MENU_ROW = cx(
  'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-ink-2',
  'transition-colors duration-200 hover:bg-sunken hover:text-ink focus-visible:bg-sunken focus-visible:text-ink focus-visible:outline-none',
);
/** The wallet chip: picture, short address and balance in one pill. */
export const CHIP = cx(
  'group inline-flex h-10 items-center gap-2 rounded-full border border-rule bg-panel py-1 pl-1 pr-3 text-[13.5px] font-semibold text-ink shadow-card dark:shadow-none',
  'transition-[transform,background-color,border-color] duration-200 ease-in-std hover:border-rule-strong hover:bg-sunken active:scale-[0.98]',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta focus-visible:ring-offset-2 focus-visible:ring-offset-page',
);

/** "Your profile" as its own button, first in the menu: picture, title and where it goes. */
export function ProfileButton({ address, onNavigate }: { address: string; onNavigate: () => void }) {
  return (
    <Link
      href="/profile"
      onClick={onNavigate}
      className="group/profile flex items-center gap-3 rounded-xl border border-rule bg-page/60 p-2.5 transition-[background-color,border-color] duration-200 hover:border-rule-strong hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
    >
      <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-select">
        <Identicon address={address} className="h-7 w-7" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-sm font-semibold text-ink"><User aria-hidden className="h-3.5 w-3.5" />Your profile</span>
        <span className="block truncate text-xs text-ink-3">Name, picture, record and settings</span>
      </span>
      <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-ink-3 transition-transform duration-200 group-hover/profile:translate-x-0.5" />
    </Link>
  );
}

const GET_USDC = 'sheen inline-flex h-8 items-center gap-1.5 rounded-full bg-cta px-3 text-xs font-semibold text-on-cta shadow-press transition-transform duration-150 hover:scale-[1.02] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta focus-visible:ring-offset-2 focus-visible:ring-offset-panel';

/** Dropdown body for a connected wallet. Pure, so it renders in tests. */
export function WalletMenuPanel({
  address, network, balance, copied, onCopy, onGetUsdc, getUsdcHref, onDisconnect, onNavigate,
}: {
  address: string;
  network: string;
  /** Formatted native balance, or null while unknown. */
  balance: string | null;
  copied: boolean;
  onCopy: () => void;
  /** Left out where the site cannot bridge USDC to the wallet's network. */
  onGetUsdc?: () => void;
  /** Where to get USDC when there is no bridge: the faucet, on testnet. */
  getUsdcHref?: string;
  onDisconnect: () => void;
  onNavigate: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <ProfileButton address={address} onNavigate={onNavigate} />

      <div className="px-3 pb-1 pt-2.5">
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-ink-3">Connected wallet</p>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-rule px-2 py-0.5 text-[11px] text-ink-2">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-success" />{network}
          </span>
        </div>
        <div className="mt-1.5 flex items-start gap-2">
          <span className="min-w-0 flex-1 break-all font-mono text-xs leading-5 text-ink">{address}</span>
          <button
            type="button"
            onClick={onCopy}
            aria-label={copied ? 'Address copied' : 'Copy address'}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
          >
            {copied ? <Check aria-hidden className="anim-pop h-3.5 w-3.5 text-success" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      <div className="mx-1 flex items-center justify-between gap-3 rounded-xl bg-sunken px-3 py-2.5">
        <div className="min-w-0">
          <p className="text-xs text-ink-3">Balance</p>
          <p className="font-mono text-sm font-semibold text-ink num">{balance ?? '—'}</p>
        </div>
        {onGetUsdc && <button type="button" onClick={onGetUsdc} className={GET_USDC}><Plus aria-hidden className="h-3.5 w-3.5" />Get USDC</button>}
        {getUsdcHref && (
          <a href={getUsdcHref} target="_blank" rel="noopener noreferrer" onClick={onNavigate} className={GET_USDC}>
            <Plus aria-hidden className="h-3.5 w-3.5" />Get USDC<span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
      </div>

      <div className="mt-1 border-t border-rule pt-1">
        <Link href="/portfolio" onClick={onNavigate} className={MENU_ROW}>
          <Wallet aria-hidden strokeWidth={1.7} className="h-4 w-4" />Portfolio
        </Link>
        <button type="button" onClick={onDisconnect} className={cx(MENU_ROW, 'hover:text-danger focus-visible:text-danger')}>
          <LogOut aria-hidden strokeWidth={1.7} className="h-4 w-4" />Disconnect
        </button>
      </div>
    </div>
  );
}
