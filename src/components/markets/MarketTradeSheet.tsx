'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { formatUnits, type Address } from 'viem';
import { AlertCircle, Loader2 } from 'lucide-react';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { planRouterSell, quoteBuy, readMarket, sendBuy, sendMerge, sendSell, type MarketSnapshot, type TradeContext, type TradeStep } from '@/lib/market-trade';
import { tradeReview, type Review } from '@/lib/market-trade-ui';
import { spendable } from '@/lib/account/reserve';
import { fetchBuyCheck } from '@/lib/buy-check';
import { acceptTerms, termsAccepted } from '@/lib/terms-acceptance';
import { buyProblem, MAX_DAY_USDC, MAX_TRADE_USDC, MIN_TRADE_USDC, type BuyCheck } from '@/lib/trade-limits';
import { v2YesProbability } from '@/lib/market-insight';
import { SLIPPAGE_LABEL, formatUsdc, friendlyError, minAfterSlippage, parseUsdc } from '@/lib/v2-trade-ui';
import { useRefreshUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useWallet } from '@/hooks/useWallet';
import Sheet from '@/components/ui/Sheet';
import { buttonClasses } from '@/components/ui/Button';
import { usdcUnit } from '@/components/ui/format';
import { showTxToast } from '@/components/ui/TxToast';

type Token = 'YES' | 'NO';
type Action = 'buy' | 'sell' | 'merge';
/** What the user agreed to on the review step. The trade uses these numbers, whatever the price does afterwards. */
type Agreed = { action: Action; token: Token; amount: bigint; out: bigint; min: bigint };

const STEP_TEXT: Record<TradeStep, string> = {
  checking: 'Checking the market…', signing: 'Sign the payment in your wallet…', approving: 'Approve this exact amount in your wallet…',
  confirming: 'Confirm in your wallet…', waiting: 'Waiting for Arc to confirm…',
};
const choice = (on: boolean, tone: string) => `min-h-[44px] rounded-lg border text-sm font-semibold transition-colors duration-150 disabled:opacity-40 ${on ? tone : 'border-rule text-ink-2 hover:bg-sunken'}`;

/** Buy and sell on a V3 market from the connected wallet. Every trade is reviewed, with the amounts, before the wallet asks. */
export function MarketTradeSheet({ marketAddress, question, initial, onClose }: {
  marketAddress: Address; question: string; initial: { mode: 'buy' | 'sell'; token: Token; amount?: number }; onClose: () => void;
}) {
  const trade = useTradeNetwork();
  const publicClient = usePublicClient({ chainId: trade.chain.id });
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const { isWrongNetwork, switchChain } = useWallet();
  const refreshBalance = useRefreshUsdcBalance();
  const [mode, setMode] = useState(initial.mode);
  const [token, setToken] = useState<Token>(initial.token);
  const [amount, setAmount] = useState(initial.mode === 'buy' && initial.amount ? String(initial.amount) : '');
  const [live, setLive] = useState<MarketSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [quote, setQuote] = useState<{ key: string; out: bigint } | null>(null);
  const [agreed, setAgreed] = useState<Agreed | null>(null);
  const [step, setStep] = useState<TradeStep | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [checked, setChecked] = useState<{ wallet: string; check: BuyCheck } | null>(null);
  const [agreedBy, setAgreedBy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!publicClient) return;
    try {
      setLive(await readMarket({ trade, market: marketAddress, publicClient, account: address }));
      setLoadError(null);
    } catch (e) {
      setLoadError(friendlyError(e));
    }
  }, [publicClient, trade, marketAddress, address]);
  useEffect(() => { void load(); }, [load]);
  // Only to say it early. sendBuy asks again before the wallet opens, and sends nothing without an answer.
  const loadLimits = useCallback(() => {
    if (address && trade.live) fetchBuyCheck(trade.id, address).then((check) => setChecked({ wallet: address, check })).catch(() => {});
  }, [address, trade]);
  useEffect(loadLimits, [loadLimits]);
  const limits = checked?.wallet === address ? checked?.check ?? null : null;

  const unit = usdcUnit(trade.testnet);
  const buyYes = token === 'YES';
  const raw = parseUsdc(amount);
  const amountRaw = raw ?? 0n;
  const held = live ? (buyYes ? live.balances.yes : live.balances.no) : 0n;
  const pairs = live ? (live.balances.yes < live.balances.no ? live.balances.yes : live.balances.no) : 0n;

  // A buy is priced by the router itself, a sale by the same maths the router runs.
  const quoteKey = `${token}:${amountRaw}`;
  useEffect(() => {
    if (!publicClient || mode !== 'buy' || amountRaw < MIN_TRADE_USDC) return;
    let current = true;
    quoteBuy({ trade, market: marketAddress, publicClient }, buyYes, amountRaw)
      .then((out) => { if (current) setQuote({ key: quoteKey, out }); })
      .catch(() => { if (current) setError('Could not get a price from Arc. Try again in a moment.'); });
    return () => { current = false; };
  }, [publicClient, trade, marketAddress, mode, buyYes, amountRaw, quoteKey, live]);

  const sellPlan = live && mode === 'sell' && amountRaw > 0n && amountRaw <= held ? planRouterSell(live, buyYes, amountRaw) : null;
  const out = mode === 'buy' ? (quote?.key === quoteKey ? quote.out : 0n) : sellPlan?.usdc ?? 0n;
  const empty = live !== null && (live.reserves.yes === 0n || live.reserves.no === 0n);
  const yesPrice = live && !empty ? v2YesProbability(live.reserves.yes, live.reserves.no) : null;
  const priceOf = (t: Token) => (yesPrice === null ? null : t === 'YES' ? yesPrice : 1 - yesPrice);

  const problem = !live ? null
    : live.settled ? 'This market has its result, so trading is over. Winning tokens are claimed on the market page.'
      : !live.open ? 'Trading on this market is closed or paused.'
        : empty ? 'Not open for trading yet. This market has no USDC in its pool.'
          : raw === null ? 'Enter a valid amount with up to 6 decimals.'
            : mode === 'buy' ? (
              amountRaw > 0n || limits?.blocked ? buyProblem(amountRaw, limits)
                ?? (address && amountRaw > spendable(live.balances.usdc) ? `You have ${formatUsdc(live.balances.usdc, unit)}. Keep about 0.05 ${unit} for the network fee.` : null) : null
            ) : amountRaw > held ? `You hold ${formatUsdc(held, token)}.`
              : amountRaw > 0n && !sellPlan ? 'This amount is too small to sell.' : null;

  const reset = () => { setAgreed(null); setError(null); setDone(null); };
  // Asked once per wallet, before its first buy with real money. Selling and claiming never ask.
  const asksTerms = mode === 'buy' && !trade.testnet && address !== undefined && !termsAccepted(address);
  const review = () => {
    reset();
    if (asksTerms) acceptTerms(address);
    setAgreed({ action: mode, token, amount: amountRaw, out, min: mode === 'buy' ? minAfterSlippage(out) : sellPlan!.minUsdc });
  };

  const confirm = async (deal: Agreed) => {
    if (!publicClient || !walletClient || !address) { setError('Connect your wallet first.'); return; }
    const ctx: TradeContext = { trade, market: marketAddress, publicClient, walletClient, account: address };
    setError(null); setDone(null); setStep('checking');
    try {
      let title: string; let hash: string;
      if (deal.action === 'buy') {
        const r = await sendBuy(ctx, { buyYes: deal.token === 'YES', usdcIn: deal.amount, minTokensOut: deal.min, check: () => fetchBuyCheck(trade.id, address), onStep: setStep });
        title = `Bought ${formatUsdc(r.tokensOut, deal.token)} for ${formatUsdc(deal.amount, unit)}`; hash = r.hash;
      } else if (deal.action === 'sell') {
        const r = await sendSell(ctx, { sellYes: deal.token === 'YES', tokensIn: deal.amount, minUsdcOut: deal.min, onStep: setStep });
        title = `Sold ${formatUsdc(deal.amount, deal.token)} for ${formatUsdc(r.usdcOut, unit)}`; hash = r.hash;
      } else {
        const r = await sendMerge(ctx, setStep);
        title = `Got ${formatUsdc(r.usdcOut, unit)} back`; hash = r.hash;
      }
      setDone(title); setAmount('');
      showTxToast({ title, hash, explorer: trade.explorer });
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setStep(null); setAgreed(null);
      void refreshBalance();
      loadLimits();
      await load();
    }
  };

  const busy = step !== null;
  const lines: Review | null = agreed ? tradeReview({ ...agreed, unit, network: trade.chain.name, testnet: trade.testnet }) : null;
  const maxRaw = live ? (mode === 'buy' ? least(spendable(live.balances.usdc), MAX_TRADE_USDC, limits ? leftToday(limits) : MAX_DAY_USDC) : held) : 0n;

  return (
    <Sheet open onClose={onClose} title={agreed ? 'Check your trade' : 'Trade'} description={trade.testnet ? 'Test USDC on Arc Testnet' : 'Real USDC on Arc mainnet'}>
      <div className="space-y-4">
        <p className="text-sm text-ink">{question}</p>
        {loadError ? <p role="alert" className="text-sm text-danger">{loadError}</p>
          : !live ? <p role="status" className="animate-pulse text-sm text-ink-2">Reading the market from Arc…</p>
            : agreed && lines ? (
              <>
                <dl className="space-y-2 rounded-lg border border-rule bg-sunken p-3 text-sm">
                  {lines.rows.map(([name, value]) => (
                    <div key={name} className="flex justify-between gap-4"><dt className="text-ink-2">{name}</dt><dd className="text-right font-mono font-semibold text-ink num">{value}</dd></div>
                  ))}
                </dl>
                <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed text-ink">{lines.note}</p>
                <button type="button" onClick={() => void confirm(agreed)} disabled={busy} className={`${buttonClasses('primary', 'lg')} w-full gap-2`}>
                  {busy ? <Loader2 size={16} className="animate-spin" /> : null}{step ? STEP_TEXT[step] : lines.button}
                </button>
                {busy ? null : <button type="button" onClick={reset} className={`${buttonClasses('secondary', 'lg')} w-full`}>Go back</button>}
              </>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Buy or sell">
                  {(['buy', 'sell'] as const).map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => { setMode(m); setAmount(''); reset(); }} className={choice(mode === m, 'border-ink bg-sunken text-ink')}>{m === 'buy' ? 'Buy' : 'Sell'}</button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="YES or NO">
                  {(['YES', 'NO'] as const).map((t) => {
                    const price = priceOf(t);
                    return (
                      <button key={t} type="button" role="radio" aria-checked={token === t} onClick={() => { setToken(t); if (mode === 'sell') setAmount(''); reset(); }}
                        className={choice(token === t, t === 'YES' ? 'border-yes bg-yes-subtle text-yes' : 'border-no bg-no-subtle text-no')}>
                        {t}{price === null ? '' : ` ${Math.round(price * 100)}¢`}
                      </button>
                    );
                  })}
                </div>
                <label htmlFor="market-trade-amount" className="block text-[13px] font-medium text-ink-2">{mode === 'buy' ? `Amount in ${unit}` : `${token} tokens to sell`}</label>
                <div className="flex items-center gap-2 rounded-lg border border-rule-strong bg-sunken px-3 py-2 focus-within:border-ink-2 focus-within:ring-2 focus-within:ring-cta/40">
                  <input id="market-trade-amount" value={amount} onChange={(e) => { setAmount(e.target.value); reset(); }} inputMode="decimal" placeholder={mode === 'buy' ? '1.00' : '0.00'} autoComplete="off"
                    className="min-w-0 flex-1 bg-transparent font-mono text-2xl font-semibold text-ink outline-none placeholder:text-ink-3 num" />
                  <button type="button" disabled={maxRaw <= 0n} onClick={() => { setAmount(formatUnits(maxRaw, 6)); reset(); }} className="h-9 rounded-md border border-rule-strong px-3 text-sm font-medium text-ink-2 hover:text-ink disabled:opacity-40">Max</button>
                </div>
                <p className="text-xs text-ink-2">
                  {!address ? 'Connect a wallet to trade. ' : mode === 'buy' ? `You have ${formatUsdc(live.balances.usdc, unit)}. ` : `You hold ${formatUsdc(live.balances.yes, 'YES')} and ${formatUsdc(live.balances.no, 'NO')}. `}
                  {mode === 'buy' && !limits?.blocked ? `You can buy for 1 to 100 USDC at a time${limits ? `, and for ${Number(leftToday(limits) / 10_000n) / 100} USDC more today` : ''}.` : ''}
                </p>
                {out > 0n && !problem ? (
                  <div className="space-y-1 rounded-lg border border-rule bg-sunken p-3 text-sm" aria-live="polite">
                    <strong className="font-mono font-semibold text-ink num">You get about {formatUsdc(out, mode === 'buy' ? token : unit)}</strong>
                    <span className="block text-xs leading-relaxed text-ink-2">
                      {averagePrice(mode, amountRaw, out)} per {token} token on average, with all trading fees counted. If the price moves by more than {SLIPPAGE_LABEL} before it is confirmed, the trade stops and you keep your {mode === 'buy' ? 'USDC' : 'tokens'}.
                    </span>
                  </div>
                ) : null}
                {asksTerms ? (
                  <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed text-ink">
                    <p>This is real USDC, and you can lose all of it. Probex is new software: its contracts, its price sources or this site can fail. A trade cannot be undone. Probex is independent and is not made or endorsed by Circle, Arc or xAI.</p>
                    <label className="flex min-h-[44px] cursor-pointer items-center gap-2">
                      <input type="checkbox" checked={agreedBy === address} onChange={(e) => setAgreedBy(e.target.checked ? address : null)} className="h-5 w-5 shrink-0 accent-current" />
                      <span>I am of legal age, I may use prediction markets where I live, and I accept the <Link href="/terms" target="_blank" rel="noopener" className="underline">Terms</Link>.</span>
                    </label>
                  </div>
                ) : null}
                {isWrongNetwork ? (
                  <button type="button" onClick={() => switchChain({ chainId: trade.chain.id })} className={`${buttonClasses('primary', 'lg')} w-full`}>Switch your wallet to {trade.chain.name}</button>
                ) : (
                  <button type="button" onClick={review} disabled={!address || out <= 0n || Boolean(problem) || (asksTerms && agreedBy !== address)} className={`${buttonClasses('primary', 'lg')} w-full`}>Review {mode === 'buy' ? 'buy' : 'sale'}</button>
                )}
                {pairs > 0n && !live.settled && !isWrongNetwork ? (
                  <button type="button" onClick={() => { reset(); setAgreed({ action: 'merge', token, amount: pairs, out: pairs, min: pairs }); }} className={`${buttonClasses('secondary', 'lg')} w-full`}>
                    Turn {formatUsdc(pairs, 'YES + NO')} into {formatUsdc(pairs, unit)}
                  </button>
                ) : null}
              </>
            )}
        {(problem && !agreed) || error ? <div role="alert" className="flex gap-2 rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger"><AlertCircle size={16} className="mt-0.5 shrink-0" /><span>{error ?? problem}</span></div> : null}
        {done ? <p role="status" className="rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-success">{done}.</p> : null}
      </div>
    </Sheet>
  );
}

const least = (...amounts: bigint[]): bigint => amounts.reduce((a, b) => (b < a ? b : a));
const leftToday = ({ spent }: BuyCheck): bigint => (spent < MAX_DAY_USDC ? MAX_DAY_USDC - spent : 0n);

const averagePrice = (mode: 'buy' | 'sell', amount: bigint, out: bigint): string => {
  const [usdc, tokens] = mode === 'buy' ? [amount, out] : [out, amount];
  return `${(Number(usdc) / Number(tokens) * 100).toFixed(1)}¢`;
};
