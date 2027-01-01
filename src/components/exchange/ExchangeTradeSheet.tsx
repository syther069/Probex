'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { formatUnits } from 'viem';
import { useQuery } from '@tanstack/react-query';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { buttonClasses } from '@/components/ui/Button';
import Sheet from '@/components/ui/Sheet';
import { usdcUnit } from '@/components/ui/format';
import { useWallet } from '@/hooks/useWallet';
import { fetchOrder, placeOrder, type PlaceStep } from '@/lib/exchange/orders';
import { fullNote, limitNote, type LimitsNow } from '@/lib/exchange/limits';
import { bestCents, LOT, mostItTakes, orderProblem, previewOrder, tokensFor, withoutOwn, type Token } from '@/lib/exchange/trade';
import type { ExchangeMarket, ExchangeRules, OrderView, WalletView } from '@/lib/exchange/types';
import { amountText, atMostText } from '@/lib/exchange/words';
import { acceptTerms, termsAccepted } from '@/lib/terms-acceptance';
import { friendlyError, parseUsdc } from '@/lib/v2-trade-ui';
import NoUsdcHint from './NoUsdcHint';
import OrderResult from './OrderResult';
import RealMoneyNote from './RealMoneyNote';

const STEP_TEXT: Record<PlaceStep, string> = {
  checking: 'Checking your wallet…', approving: 'Allow this USDC amount in your wallet…', confirming: 'Waiting for Arc to confirm the permission…',
  signing: 'Sign the order in your wallet…', placing: 'Looking for the other side…',
};
const choice = (on: boolean, tone: string) => `min-h-[44px] rounded-lg border text-sm font-semibold transition-colors duration-150 disabled:opacity-40 ${on ? tone : 'border-rule text-ink-2 hover:bg-sunken'}`;
const field = 'flex min-h-[54px] items-center gap-2 rounded-lg border border-rule-strong bg-sunken px-3 py-2 focus-within:border-ink-2 focus-within:ring-2 focus-within:ring-cta/40';
const input = 'min-w-0 flex-1 bg-transparent font-mono text-2xl font-semibold text-ink outline-none placeholder:text-ink-3 num';

/** Buy or sell on the exchange: an order with a price, signed by the connected wallet and matched with somebody else's. */
export default function ExchangeTradeSheet({ market, rules, limits, wallet, walletError, initial, onChanged, onClose }: {
  market: ExchangeMarket; rules: ExchangeRules | null; limits: LimitsNow | null; wallet: WalletView | null; walletError: boolean;
  initial: { buy: boolean; token: Token; amount?: number }; onChanged: () => void; onClose: () => void;
}) {
  const trade = useTradeNetwork();
  const publicClient = usePublicClient({ chainId: trade.chain.id });
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const { isWrongNetwork, switchChain } = useWallet();
  const [buy, setBuy] = useState(initial.buy);
  const [token, setToken] = useState<Token>(initial.token);
  const [amount, setAmount] = useState(initial.buy && initial.amount ? String(initial.amount) : '');
  /** What the visitor typed; null follows the best waiting order. */
  const [typed, setTyped] = useState<string | null>(null);
  const [step, setStep] = useState<PlaceStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<OrderView | null>(null);
  const [agreedBy, setAgreedBy] = useState<string | null>(null);

  const unit = usdcUnit(trade.testnet || trade.local);
  const side = { buy, yes: token === 'YES' };
  const book = withoutOwn(market.book, wallet?.orders ?? []);
  const best = bestCents(book, side);
  const price = typed ?? (best === null ? '' : String(best));
  const cents = /^[1-9]\d?$/.test(price) ? Number(price) : null;
  const raw = parseUsdc(amount);
  const tokens = raw === null || cents === null || !rules ? 0n : buy ? tokensFor(raw, cents, rules.minBuy) : raw - raw % LOT;
  const deal = cents !== null && tokens > 0n ? previewOrder(side, tokens, cents, book, market.feeBps) : null;
  const limit = deal ? limitNote({ buy, tokens, limits, locked: market.locked, unit }) : null;
  const small = buy && cents !== null && raw !== null && raw > 0n && rules !== null && raw < rules.minBuy;
  const problem = !rules ? null
    : raw === null ? 'Enter a valid amount with up to 6 decimals.'
      // The hint under the fields already asks for a price.
      : price === '' ? null
        : small ? `The smallest buy is ${amountText(rules.minBuy, unit)}.`
          : !buy && raw > 0n && tokens === 0n ? 'The smallest sale is 0.01 tokens.'
            : orderProblem({ side, tokens, cents, market, rules, wallet, unit });

  // An order whose match is on its way is asked about until Arc has confirmed it.
  const live = useQuery({
    queryKey: ['exchange-order', placed?.hash], queryFn: () => fetchOrder(placed!.hash), enabled: placed !== null,
    refetchInterval: ({ state }) => (['matched', 'sent'].includes((state.data ?? placed)?.state ?? '') ? 1_500 : 8_000),
  });
  const result = live.data ?? placed;

  const reset = () => { setError(null); setPlaced(null); };
  const held = wallet ? (side.yes ? wallet.yes - wallet.yesOffered : wallet.no - wallet.noOffered) : 0n;
  const free = wallet && wallet.usdc > wallet.needed ? wallet.usdc - wallet.needed : 0n;
  const most = buy ? (free * 10_000n / BigInt(10_000 + market.feeBps)) / 10_000n * 10_000n : held;
  const asksTerms = buy && address !== undefined && !termsAccepted(address);
  const permission = buy && wallet && cents !== null && deal ? wallet.needed + mostItTakes(tokens, cents, market.feeBps) : 0n;
  const asksPermission = wallet !== null && permission > wallet.approved;

  const place = async () => {
    if (!publicClient || !walletClient || !address || !rules || cents === null || !deal) { setError('Connect your wallet first.'); return; }
    reset();
    if (asksTerms) acceptTerms(address);
    try {
      const { order } = await placeOrder({ chain: trade.chain, exchange: trade.exchange, usdc: trade.usdc, publicClient, walletClient, account: address },
        { market, rules, side, tokens, cents, onStep: setStep });
      setPlaced(order); setAmount('');
      if (!order) setError('Your order is on the list. Its state could not be read just now; it shows under your orders in a moment.');
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setStep(null);
      onChanged();
    }
  };

  const busy = step !== null;
  const row = (name: string, value: string, note?: string) => (
    <div className="flex justify-between gap-4">
      <dt className="text-ink-2">{name}{note ? <span className="block text-xs text-ink-3">{note}</span> : null}</dt>
      <dd className="shrink-0 whitespace-nowrap text-right font-mono font-semibold text-ink num">{value}</dd>
    </div>
  );
  const feeNote = `${market.feeBps / 100}%, only for the part that is matched at once`;

  return (
    <Sheet open onClose={onClose} title="Trade" description={trade.local ? 'Test USDC on a local copy of Arc mainnet' : 'Real USDC on Arc mainnet'}>
      <div className="space-y-4">
        <p className="text-sm text-ink">{market.question}</p>
        {placed && result ? (
          <>
            <OrderResult order={result} unit={unit} explorer={trade.local ? null : trade.explorer} full={fullNote(limits, market.locked, unit)} />
            <button type="button" onClick={reset} className={`${buttonClasses('secondary', 'lg')} w-full`}>Place another order</button>
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Buy or sell">
              {([true, false] as const).map((b) => (
                <button key={String(b)} type="button" role="radio" aria-checked={buy === b} disabled={busy} onClick={() => { setBuy(b); setAmount(''); setTyped(null); reset(); }} className={choice(buy === b, 'border-ink bg-sunken text-ink')}>{b ? 'Buy' : 'Sell'}</button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="YES or NO">
              {(['YES', 'NO'] as const).map((t) => {
                const waits = bestCents(book, { buy, yes: t === 'YES' });
                return (
                  <button key={t} type="button" role="radio" aria-checked={token === t} disabled={busy} onClick={() => { setToken(t); setTyped(null); if (!buy) setAmount(''); reset(); }}
                    className={choice(token === t, t === 'YES' ? 'border-yes bg-yes-subtle text-yes' : 'border-no bg-no-subtle text-no')}>
                    {t}{waits === null ? '' : ` ${waits}¢`}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_132px] gap-3">
              <div className="space-y-2">
                <label htmlFor="exchange-amount" className="block text-[13px] font-medium text-ink-2">{buy ? `Amount in ${unit}` : `${token} tokens to sell`}</label>
                <div className={field}>
                  <input id="exchange-amount" value={amount} disabled={busy} onChange={(e) => { setAmount(e.target.value.trim()); reset(); }} inputMode="decimal" placeholder={buy ? '10' : '0.00'} autoComplete="off" className={input} />
                  <button type="button" disabled={busy || most <= 0n} onClick={() => { setAmount(formatUnits(buy && rules && most > rules.orderLimit ? rules.orderLimit : most, 6)); reset(); }} className="h-9 rounded-md border border-rule-strong px-3 text-sm font-medium text-ink-2 hover:text-ink disabled:opacity-40">Max</button>
                </div>
              </div>
              <div className="space-y-2">
                <label htmlFor="exchange-price" className="block text-[13px] font-medium text-ink-2">Price per {token}</label>
                <div className={field}>
                  <input id="exchange-price" value={price} disabled={busy} onChange={(e) => { setTyped(e.target.value.trim()); reset(); }} inputMode="numeric" maxLength={2} placeholder="–" autoComplete="off" className={input} />
                  <span aria-hidden className="text-lg text-ink-3">¢</span>
                </div>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-ink-2">
              {!address ? 'Connect a wallet to trade. ' : walletError ? 'Your balance could not be read just now. ' : !wallet ? 'Reading your balance… '
                : buy ? `You have ${amountText(wallet.usdc, unit)}${wallet.needed > 0n ? `, and your waiting orders need up to ${atMostText(wallet.needed, unit)} of it` : ''}. ` : `You can sell ${amountText(held, token)}. `}
              {best === null ? `Nobody waits on the other side${buy ? '' : ' to buy it'} yet, so choose the price you want.` : `${best}¢ is the best price that waits now.`}
            </p>
            {buy && wallet && rules ? <NoUsdcHint usdc={wallet.usdc} least={rules.minBuy} local={trade.local} /> : null}
            {deal ? (
              <dl className="space-y-2 rounded-lg border border-rule bg-sunken p-3 text-sm" aria-live="polite">
                {buy ? (
                  <>
                    {row('You pay, at most', atMostText(deal.usdc, unit))}
                    {row('Fee, at most', atMostText(deal.fee, unit), feeNote)}
                    {row('You get', amountText(deal.tokens, token))}
                    {row(`If ${token} wins, you get`, amountText(deal.tokens, unit))}
                    {row(`If ${token} loses, you get`, amountText(0n, unit))}
                  </>
                ) : (
                  <>
                    {row('You sell', amountText(deal.tokens, token))}
                    {row('You get, at least', amountText(deal.usdc, unit))}
                    {row('Less the fee, at most', atMostText(deal.fee, unit), feeNote)}
                  </>
                )}
              </dl>
            ) : null}
            {deal && !problem ? (
              <p className="text-xs leading-relaxed text-ink-2">
                {limit ? <span className="font-medium text-warning">{limit}</span> : deal.now === 0n ? `Nobody waits at ${cents}¢ now. Your order waits until someone takes the other side, you cancel it, or trading ends.`
                  : deal.now === deal.tokens ? `All of it can be matched now, for about ${amountText(deal.nowUsdc, unit)}.`
                    : `About ${amountText(deal.now, token)} can be matched now, for about ${amountText(deal.nowUsdc, unit)}. The rest waits.`}
                {asksPermission ? ` First your wallet asks for permission to use up to ${atMostText(permission, unit)}. That costs a small network fee. Then it asks for one free signature.` : wallet ? ' Your wallet asks for one free signature.' : ''}
              </p>
            ) : null}
            <RealMoneyNote limits={limits} local={trade.local} />
            {asksTerms ? (
              <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed text-ink">
                <p>The contract, its sources or this site can fail. A match cannot be undone. Probex is independent and is not made or endorsed by Circle, Arc or xAI.</p>
                <label className="flex min-h-[44px] cursor-pointer items-center gap-2">
                  <input type="checkbox" checked={agreedBy === address} onChange={(e) => setAgreedBy(e.target.checked ? address : null)} className="h-5 w-5 shrink-0 accent-current" />
                  <span>I am of legal age, I may use prediction markets where I live, and I accept the <Link href="/terms" target="_blank" rel="noopener" className="underline">Terms</Link>.</span>
                </label>
              </div>
            ) : null}
            {isWrongNetwork ? (
              <button type="button" onClick={() => switchChain({ chainId: trade.chain.id })} className={`${buttonClasses('primary', 'lg')} w-full`}>Switch your wallet to {trade.chain.name}</button>
            ) : (
              <button type="button" onClick={() => void place()} disabled={busy || !address || !wallet || !deal || Boolean(problem) || (asksTerms && agreedBy !== address)} className={`${buttonClasses('primary', 'lg')} w-full gap-2`}>
                {busy ? <Loader2 size={16} className="animate-spin" /> : null}
                {step ? STEP_TEXT[step] : `${buy ? 'Buy' : 'Sell'} ${token}${cents === null ? '' : ` at ${cents}¢`}`}
              </button>
            )}
          </>
        )}
        {error || (problem && !placed) ? <div role="alert" className="flex gap-2 rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error ?? problem}</span></div> : null}
      </div>
    </Sheet>
  );
}
