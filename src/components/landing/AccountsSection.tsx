import { ArrowRight, Wallet, Fingerprint, CircleDollarSign, CheckCheck } from 'lucide-react';
import Button from '@/components/ui/Button';
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';
import s from './landing.module.css';

export default function AccountsSection() {
  const testnet = activeArcNetworkId === 'testnet';
  const Access = ACCOUNTS_ENABLED ? Fingerprint : Wallet;
  return (
    <section aria-labelledby="accounts-heading" className={s.access}>
      <div className={s.frame + ' ' + s.split}>
        <div>
          <p className={s.label}>{activeArcNetwork.name}</p>
          <h2 id="accounts-heading">{testnet ? 'Try a trade with test USDC.' : 'Trade in USDC.'}</h2>
          <Button href="/markets" size="lg">Open markets <ArrowRight size={18} aria-hidden /></Button>
        </div>
        <ul>
          <li><Access aria-hidden />{ACCOUNTS_ENABLED ? 'Sign in with a passkey or connect your wallet.' : 'Connect a wallet that supports ' + activeArcNetwork.name + '.'}</li>
          <li><CircleDollarSign aria-hidden />{testnet ? 'Get free test USDC from the Circle faucet. It has no real value.' : 'Fund your account with USDC on Arc.'}</li>
          <li><CheckCheck aria-hidden />{ACCOUNTS_ENABLED ? 'Approve and buy in one confirmation with your Probex account.' : 'Preview your order and confirm in your wallet. USDC covers network fees too.'}</li>
        </ul>
      </div>
    </section>
  );
}
