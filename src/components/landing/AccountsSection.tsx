import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { activeArcNetwork, activeArcNetworkId } from '@/lib/arc-network';

export default function AccountsSection() {
  const testnet = activeArcNetworkId === 'testnet';
  const facts = ACCOUNTS_ENABLED
    ? [
        { title: 'Sign in with a passkey', body: 'Your Probex account is a smart account you own. No seed phrase, and Probex never holds your keys or funds.' },
        { title: testnet ? 'Add test USDC' : 'Add USDC', body: testnet ? 'Get free test USDC from the Circle faucet and send it to your account address. It has no real value.' : `Send USDC on ${activeArcNetwork.name} to your account address.` },
        { title: 'Trade in one confirmation', body: 'Approving and buying happen together, and the network fee is paid in USDC.' },
      ]
    : [
        { title: 'Connect a wallet', body: `Any wallet that supports ${activeArcNetwork.name} works. Probex never holds your keys or funds.` },
        { title: testnet ? 'Add test USDC' : 'Add USDC', body: testnet ? 'Get free test USDC from the Circle faucet. It has no real value, and it also pays the network fee.' : 'USDC also pays the network fee, so you need no other token.' },
        { title: 'Trade and claim', body: 'Buy YES or NO, sell before trading stops, and claim winnings from your portfolio.' },
      ];
  return (
    <section aria-labelledby="accounts-heading" className="border-t border-rule py-12 sm:py-16">
      <h2 id="accounts-heading" className="text-2xl font-semibold tracking-tight text-ink">Getting started takes a minute</h2>
      <dl className="mt-8 grid gap-8 md:grid-cols-3">
        {facts.map((f) => (
          <div key={f.title}>
            <dt className="text-base font-medium text-ink">{f.title}</dt>
            <dd className="mt-2 text-[15px] leading-relaxed text-ink-2">{f.body}</dd>
          </div>
        ))}
      </dl>
      {testnet && (
        <p className="mt-8 max-w-reading text-sm text-ink-3">
          Probex is on {activeArcNetwork.name}. Mainnet comes after the contracts are audited.
        </p>
      )}
    </section>
  );
}
