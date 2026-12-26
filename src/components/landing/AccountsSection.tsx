import { ArrowRight, BookOpen, CheckCheck, CircleDollarSign, Fingerprint, Wallet } from 'lucide-react';
import Link from 'next/link';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';
import s from './landing.module.css';
import SiteLink from '@/components/ui/SiteLink';

/** Closing panel: how to start, in three lines, and the two ways in. */
export default function AccountsSection() {
  const testnet = activeArcNetworkId === 'testnet';
  const Access = ACCOUNTS_ENABLED ? Fingerprint : Wallet;
  return (
    <section aria-labelledby="accounts-heading" className={`${s.panel} ${s.closing}`}>
      <div className={`${s.frame} ${s.split}`}>
        <div>
          <p className={s.kicker}>{activeArcNetwork.name}</p>
          <h2 id="accounts-heading" className={s.h2}>{testnet ? 'Try a trade with test USDC.' : 'Trade your take in USDC.'}</h2>
          <p className={s.lede}>{testnet ? 'It takes about a minute, and test USDC has no real value.' : 'It takes about a minute. You confirm every trade yourself.'}</p>
          <div className={s.actions}>
            <Link href="/markets" className={`${s.btn} ${s.btnMint}`}>Open markets <ArrowRight size={18} aria-hidden /></Link>
            <SiteLink href="/docs/first-trade" className={`${s.btn} ${s.btnGhost}`}><BookOpen size={17} aria-hidden /> Read the guide</SiteLink>
          </div>
        </div>
        <ul className={s.closingList}>
          <li><Access aria-hidden size={20} />{ACCOUNTS_ENABLED ? 'Sign in with a passkey or connect your wallet.' : 'Connect a wallet that supports ' + activeArcNetwork.name + '.'}</li>
          <li><CircleDollarSign aria-hidden size={20} />{testnet ? 'Get free test USDC from the Circle faucet. It has no real value.' : 'Fund your account with USDC on Arc.'}</li>
          <li><CheckCheck aria-hidden size={20} />{ACCOUNTS_ENABLED ? 'Approve and buy in one confirmation with your Probex account.' : 'Preview your order and confirm in your wallet. USDC covers network fees too.'}</li>
        </ul>
      </div>
    </section>
  );
}
