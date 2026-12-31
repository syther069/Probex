import { ArrowRight, BookOpen, CheckCheck, CircleDollarSign, Fingerprint, Wallet } from 'lucide-react';
import Link from 'next/link';
import type { LandingNetwork } from './landingNetwork';
import s from './landing.module.css';
import SiteLink from '@/components/ui/SiteLink';

/** Closing panel: how to start, in three lines, and the two ways in. */
export default function AccountsSection({ net }: { net: LandingNetwork }) {
  const { testnet } = net;
  const Access = net.accounts ? Fingerprint : Wallet;
  return (
    <section aria-labelledby="accounts-heading" className={`${s.panel} ${s.closing}`}>
      <div className={`${s.frame} ${s.split}`}>
        <div>
          <p className={s.kicker}>{net.name}</p>
          <h2 id="accounts-heading" className={s.h2}>{testnet ? 'Try a trade with test USDC.' : 'Trade your take in USDC.'}</h2>
          <p className={s.lede}>{testnet ? 'It takes about a minute, and test USDC has no real value.' : 'You sign every order yourself. Only use what you can afford to lose.'}</p>
          <div className={s.actions}>
            <Link href="/markets" className={`${s.btn} ${s.btnMint}`}>Open markets <ArrowRight size={18} aria-hidden /></Link>
            <SiteLink href={net.guide} className={`${s.btn} ${s.btnGhost}`}><BookOpen size={17} aria-hidden /> Read the guide</SiteLink>
          </div>
        </div>
        <ul className={s.closingList}>
          <li><Access aria-hidden size={20} />{net.accounts ? 'Sign in with a passkey or connect your wallet.' : 'Connect a wallet that supports ' + net.name + '.'}</li>
          <li><CircleDollarSign aria-hidden size={20} />{testnet ? 'Get free test USDC from the Circle faucet. It has no real value.' : 'Fund your account with USDC on Arc.'}</li>
          <li><CheckCheck aria-hidden size={20} />{net.accounts ? 'Approve and buy in one confirmation with your Probex account.' : net.exchange ? 'See the price, the fee and what you can lose, then sign your order. USDC covers network fees too.' : 'Preview your order and confirm in your wallet. USDC covers network fees too.'}</li>
        </ul>
      </div>
    </section>
  );
}
