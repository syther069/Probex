'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccount, usePublicClient } from 'wagmi';
import { CheckCircle2, ChevronDown, ChevronRight, Clock, Gavel, ShieldCheck, XCircle } from 'lucide-react';
import { detailPriceModel, PriceBar } from '@/components/markets/DetailTradeSummary';
import { MarketTimeline } from '@/components/markets/MarketTimeline';
import MobileTradeBar from '@/components/markets/MobileTradeBar';
import ShareMenu from '@/components/markets/ShareMenu';
import TradePanel from '@/components/markets/TradePanel';
import PageContainer from '@/components/layout/PageContainer';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { type ChipTone } from '@/components/ui/Chip';
import CopyButton from '@/components/ui/CopyButton';
import InkLink from '@/components/ui/InkLink';
import Sheet from '@/components/ui/Sheet';
import { formatUsd, usdcUnit } from '@/components/ui/format';
import { useRefreshUsdcBalance } from '@/hooks/useArcUsdcBalance';
import { useGlobalTime } from '@/hooks/useGlobalTime';
import { fullNote, readLimits } from '@/lib/exchange/limits';
import { fetchMarket, fetchRules, fetchWallet } from '@/lib/exchange/orders';
import { statusOf, unusedMarket } from '@/lib/exchange/listed';
import { bestCents, withoutOwn, yesPrice, type Token } from '@/lib/exchange/trade';
import type { ExchangeMarket } from '@/lib/exchange/types';
import { amountText } from '@/lib/exchange/words';
import { formatDateTime } from '@/lib/format-time';
import { closesInLabel } from '@/lib/market-scale';
import AgentForecasts from '@/components/signals/AgentForecasts';
import { agreementLabel, familyLabel, type ForecastSummary } from '@/lib/signal-intelligence/forecast-summary';
import type { AISignal } from '@/lib/signal-intelligence/types';
import DetailSection from '@/app/market/[id]/sections/DetailSection';
import GapCard from '@/app/market/[id]/sections/GapCard';
import MarketHeader from '@/app/market/[id]/sections/MarketHeader';
import SettlementSection from '@/app/market/[id]/sections/SettlementSection';
import WaitingOrders from './WaitingOrders';
import MergePairs from './MergePairs';
import RealMoneyNote from './RealMoneyNote';
import { useOrderActions } from './useOrderActions';
import YourOrders from './YourOrders';

const ExchangeTradeSheet = dynamic(() => import('./ExchangeTradeSheet'), { ssr: false });

const buyButton = {
  YES: 'border-yes/40 bg-yes-subtle hover:bg-yes text-yes hover:text-on-yes focus-visible:ring-yes',
  NO: 'border-no/40 bg-no-subtle hover:bg-no text-no hover:text-on-no focus-visible:ring-no',
} as const;
const RESULT = { yes: 'YES', no: 'NO', cancelled: 'Cancelled' } as const;

/**
 * A market of the exchange (Arc mainnet), from the same parts as the market page of the contracts. The server renders the first
 * answer; the browser asks again every few seconds. A number that is not there is left out or says so.
 */
export default function ExchangeMarketClient({ initial, renderedAt, forecast = null, signals }: {
  initial: ExchangeMarket; renderedAt: number;
  /** The stored AI forecast. Null: there is none to show. */
  forecast?: ForecastSummary | null; signals?: AISignal[];
}) {
  const trade = useTradeNetwork();
  const client = useQueryClient();
  const refreshBalance = useRefreshUsdcBalance();
  const { address } = useAccount();
  const [sheet, setSheet] = useState<{ buy: boolean; token: Token } | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);

  const fresh = useQuery({ queryKey: ['exchange-market', initial.id], queryFn: () => fetchMarket(initial.id), initialData: initial, initialDataUpdatedAt: renderedAt * 1000, staleTime: 4_000, refetchInterval: 6_000, retry: 1 });
  const market = fresh.data;
  const rules = useQuery({ queryKey: ['exchange-rules'], queryFn: fetchRules, staleTime: 60_000, retry: 2 }).data ?? null;
  // From the contract itself, because the server does not refuse a buy for which there is no room: it waits.
  const arc = usePublicClient({ chainId: trade.chain.id });
  const limits = useQuery({ queryKey: ['exchange-limits', trade.exchange], queryFn: () => readLimits(arc!, trade.exchange!), enabled: Boolean(arc && trade.exchange) && market.trading, staleTime: 10_000, refetchInterval: 20_000, retry: 1 }).data ?? null;
  const own = useQuery({ queryKey: ['exchange-wallet', address, initial.id], queryFn: () => fetchWallet(address!, initial.id), enabled: !!address, staleTime: 3_000, refetchInterval: 6_000, retry: 1 });
  const wallet = address ? own.data ?? null : null;
  const refresh = () => {
    for (const key of ['exchange-limits', 'exchange-market', 'exchange-wallet', 'exchange-order']) void client.invalidateQueries({ queryKey: [key] });
    void refreshBalance();
  };

  const actions = useOrderActions(refresh);

  const now = useGlobalTime(renderedAt);
  const unit = usdcUnit(trade.testnet || trade.local);
  const status = statusOf({ ...market, now: Math.max(now, market.now) });
  const isOpen = status === 'OPEN' && market.trading;
  const resolved = market.status === 'final';
  const unused = unusedMarket(market, Math.max(now, market.now));
  const price = isOpen ? yesPrice(market.book) : null;
  const model = detailPriceModel({ isV2: true, prediction: null, followPoolRaw: 0n, fadePoolRaw: 0n, v2YesProbability: price, v2Unfunded: price === null });
  const book = withoutOwn(market.book, wallet?.orders ?? []);
  const buyCents = { YES: bestCents(book, { buy: true, yes: true }), NO: bestCents(book, { buy: true, yes: false }) };
  const centsText = (token: Token) => (buyCents[token] === null ? null : `${buyCents[token]}¢`);
  const full = fullNote(limits, market.locked, unit);
  const holds = wallet !== null && wallet.yes + wallet.no > 0n;

  const label: [string, ChipTone, string] = resolved
    ? [market.outcome === 'cancelled' ? 'Cancelled' : 'Resolved', market.outcome === 'cancelled' ? 'neutral' : 'info',
      market.outcome === 'cancelled' ? 'This market was cancelled. Every YES or NO token pays 0.50 USDC, sent to the wallets by itself.'
        : `The result is ${RESULT[market.outcome ?? 'yes']}. Every winning token pays 1 USDC, sent to the wallets by itself.`]
    : unused ? ['Ended', 'neutral', 'This market ended without a trade. Nobody has anything in it, so it needs no result.']
    : status === 'PENDING_RESOLUTION' ? ['Pending resolution', 'warning', market.status === 'settling' ? 'A result is proposed or disputed on Arc. It is not final yet.' : 'This market has closed. The result is read from its official source next.']
      : status === 'CLOSED' ? ['Closed', 'warning', 'Trading has closed. The result comes next.']
        : market.paused ? ['Paused', 'warning', 'New matches are stopped for now. You keep what you hold, and results and payouts go on.'] : ['Open', 'success', ''];

  const controls = (
    <div className="space-y-5">
      {!resolved && <PriceBar model={model} />}
      {market.lastMatch && !resolved && (
        <p className="text-[12.5px] text-ink-3">Last match: YES at <span className="font-mono text-ink-2 num">{market.lastMatch.yesCents}¢</span>, {formatDateTime(market.lastMatch.at * 1000)}.</p>
      )}
      {isOpen ? (
        <>
          <WaitingOrders book={book} full={full !== null} />
          {full && <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[13px] text-ink">{full} You can sell, and you can buy from somebody who sells. Other buys wait.</p>}
          <div className="space-y-2.5">
            {(['YES', 'NO'] as const).map((token) => (
              <button key={token} type="button" onClick={() => setSheet({ buy: true, token })}
                className={`w-full min-h-[50px] flex items-center justify-between py-3 px-5 rounded-full border hover:shadow-press font-sans font-semibold text-[14px] tracking-[-0.01em] transition-[background-color,color,border-color,box-shadow,transform] duration-200 ease-in-std hover:scale-[1.01] active:scale-[0.98] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-panel ${buyButton[token]}`}>
                <span className="flex items-center gap-2">{token === 'YES' ? <CheckCircle2 size={18} /> : <XCircle size={18} />}Buy {token}</span>
                <span className="font-mono text-xs tabular-nums font-bold">{centsText(token) ?? 'Set a price'}</span>
              </button>
            ))}
            {holds && (
              <button type="button" onClick={() => setSheet({ buy: false, token: wallet.yes >= wallet.no ? 'YES' : 'NO' })}
                className="w-full min-h-[44px] rounded-full border border-rule bg-panel text-ink hover:border-rule-strong hover:bg-sunken font-sans font-semibold text-[13.5px] transition-[background-color,color,border-color,box-shadow,transform] duration-200 ease-in-std hover:scale-[1.01] active:scale-[0.98] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
                Sell your tokens for USDC
              </button>
            )}
          </div>
          <RealMoneyNote limits={limits} local={trade.local} />
        </>
      ) : (
        <div className="p-5 rounded-2xl bg-sunken/60 border border-rule space-y-2 text-center">
          {resolved ? <Gavel size={24} className="mx-auto text-ink" /> : <Clock size={24} className="mx-auto text-warning" />}
          <h4 className="font-mono text-xs font-bold text-ink">{resolved ? 'Official Outcome Recorded' : market.paused ? 'Trading is paused' : 'Trading closed'}</h4>
          {resolved && <p className={`font-mono text-lg font-bold tracking-tight ${market.outcome === 'yes' ? 'text-yes' : market.outcome === 'no' ? 'text-no' : 'text-ink'}`}>{market.outcome === 'cancelled' ? 'CANCELLED' : `${RESULT[market.outcome ?? 'yes']} WON`}</p>}
          <p className="text-xs text-ink-2 leading-relaxed">{label[2]}</p>
        </div>
      )}
      {holds && (
        <div className="p-4 rounded-2xl bg-sunken/60 border border-rule space-y-2">
          <span className="font-mono text-xs font-bold text-ink block">Your Position</span>
          <dl className="space-y-1.5 text-xs">
            {([['YES', wallet.yes], ['NO', wallet.no]] as const).filter(([, held]) => held > 0n).map(([token, held]) => (
              <div key={token} className="flex justify-between gap-3">
                <dt className="text-ink-2">{amountText(held, token)}</dt>
                <dd className={`font-mono font-bold num ${token === 'YES' ? 'text-yes' : 'text-no'}`}>{amountText(held, unit)} if {token} wins</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      {wallet && <MergePairs marketId={market.id} status={market.status} yes={wallet.yes} no={wallet.no} unit={unit} merge={actions.merge} />}
      {wallet && <YourOrders orders={wallet.orders} unit={unit} actions={actions} />}
      {(fresh.isError || (address && own.isError)) && (
        <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-[13px] text-warning">The exchange does not answer right now. The numbers here are from its last answer.</p>
      )}
    </div>
  );

  const title = resolved ? 'Settlement' : isOpen ? 'Trade' : 'Trading closed';
  const subtitle = resolved ? 'The recorded outcome.' : unused ? 'Nobody traded here.' : isOpen ? 'Your order is matched with somebody else’s.' : 'Waiting for the result to be recorded.';
  const fact = (name: string, value: string, mono = true) => (
    <div className="rounded-2xl border border-rule/80 bg-panel px-4 py-3 shadow-card dark:shadow-none">
      <dt className="text-xs text-ink-3">{name}</dt>
      <dd className={`mt-0.5 truncate text-ink ${mono ? 'font-mono num' : ''}`} title={mono ? undefined : value}>{value}</dd>
    </div>
  );
  const usd = (raw: bigint) => formatUsd(Number(raw) / 1e6);
  const hash = (name: string, value: string) => (
    <div className="sm:col-span-2"><dt className="text-ink-2">{name}</dt><dd className="mt-1 flex items-center gap-2"><code className="min-w-0 flex-1 break-all font-mono text-ink">{value}</code><CopyButton value={value} label={name} /></dd></div>
  );

  return (
    <>
      <PageContainer className="pt-6 pb-28 lg:pb-16">
        <div className="space-y-6">
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm text-ink-3">
            <Link href="/markets" className="hover:text-ink">Markets</Link>
            <ChevronRight aria-hidden size={14} />
            <span className="capitalize text-ink-2">{market.category}</span>
          </nav>
          {label[2] && (
            <div role="status" className={`flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${resolved ? 'border-info/40 bg-info/10' : 'border-warning/40 bg-warning/10'}`}>
              <ShieldCheck aria-hidden size={18} className={`mt-0.5 shrink-0 ${resolved ? 'text-info' : 'text-warning'}`} />
              <div><p className="font-medium text-ink">Market status: {label[0]}</p><p className="mt-0.5 text-ink-2">{label[2]}</p></div>
            </div>
          )}
          <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="min-w-0 space-y-10">
              <div className="space-y-5">
                <MarketHeader
                  title={market.question} category={market.category} status={{ label: label[0], tone: label[1] }} chips={null}
                  closes={(
                    <span className="inline-flex items-center gap-1.5">
                      <Clock aria-hidden size={15} className="text-ink-3" />
                      {resolved ? 'Settled' : unused ? 'Ended without a trade' : status === 'PENDING_RESOLUTION' ? 'Awaiting the recorded result' : closesInLabel(market.closeTime - now)}
                      <span aria-hidden className="text-ink-3">·</span>
                      <span className="text-ink-3">{formatDateTime(market.closeTime * 1000)}</span>
                    </span>
                  )}
                  actions={<ShareMenu marketId={market.id} question={market.question} aiPick={forecast?.prediction ?? null} aiConfidence={forecast?.confidence ?? null} marketYes={price} />}
                />
                <GapCard price={price} priceKind="price" ai={forecast && forecast.probability / 100} xLean={null} showX={false}
                  noPrice={status === 'OPEN' ? 'No price yet. A price needs orders that wait on both sides.' : 'Trading has ended, so there is no price any more.'} />
                <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                  {fact('AI agents', forecast ? `${agreementLabel(forecast.agreement)}${familyLabel(forecast.agreement) ? ` · ${familyLabel(forecast.agreement)}` : ''}` : '—', false)}
                  {fact('USDC in this market', usd(market.locked))}
                  {fact('Traded so far', market.volume === null ? 'Not known' : usd(market.volume), market.volume !== null)}
                </dl>
              </div>
              <DetailSection id="forecast" title="Why the AI thinks so" description="Each agent's chance of YES and its reasons. Forecasts can be wrong.">
                <AgentForecasts marketId={market.id} initialSignals={signals} marketYesProbability={price} none={status === 'OPEN'
                  ? { title: 'No AI forecast yet', message: 'Our team starts each forecast by hand. It shows here once it is made.' }
                  : { title: 'No AI forecast', message: 'No forecast was made before trading ended.' }} />
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
                  <span>Data sources:</span><span className="rounded-full border border-rule px-2 py-0.5 text-ink-2">{market.sourceName}</span>
                </p>
              </DetailSection>
              <SettlementSection
                xIntent={null} question={market.question}
                terms={{ rule: market.rule, ifUnclear: market.ifUnclear, sourceName: market.sourceName, sourceUrl: market.sourceUrl }}
                resolution={{
                  isV2: true, settlementLive: true, singleOperator: trade.settlement.singleOperator, arbiterMultisig: trade.settlement.arbiterMultisig,
                  category: market.category, intentSource: market.sourceName, livenessSeconds: market.disputeWindow, voidAfterSeconds: market.cancelTime - market.closeTime,
                }}
                steps={unused ? null : (
                  <MarketTimeline now={now} resolutionTime={market.closeTime} resolved={resolved} status={status}
                    outcome={market.outcome === 'cancelled' ? 'CANCELLED' : undefined} tradingCutoff={market.closeTime - market.tradingEnds} livenessSeconds={market.disputeWindow} />
                )}
              />
              <details id="proof" className="group/proof scroll-mt-20 rounded-2xl border border-rule/80 bg-panel shadow-card dark:shadow-none" open={resolved || undefined}>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta [&::-webkit-details-marker]:hidden">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <ShieldCheck aria-hidden size={16} className="shrink-0 text-ink-2" />
                    <span className="font-medium text-ink">Proof and contract</span>
                    <span className="hidden truncate text-sm text-ink-3 sm:inline">The exact terms, their hash and the fee</span>
                  </span>
                  <ChevronDown aria-hidden size={16} className="shrink-0 text-ink-3 transition-transform duration-200 group-open/proof:rotate-180" />
                </summary>
                <div className="space-y-4 border-t border-rule px-5 py-5 text-sm">
                  <p className="text-ink-2">Every order for this market is signed for the text below. Changing one letter would make another market.</p>
                  <pre className="whitespace-pre-wrap break-words rounded-lg bg-sunken p-4 font-mono text-xs leading-relaxed text-ink">{market.termsText}</pre>
                  <dl className="grid gap-3 rounded-lg bg-sunken p-4 text-xs sm:grid-cols-2">
                    {hash('Hash of the text', market.termsHash)}
                    {hash('Market ID', market.id)}
                    {trade.exchange && hash('Exchange contract', trade.exchange)}
                    <div><dt className="text-ink-2">Trading fee</dt><dd className="mt-1 font-mono text-ink">{market.feeBps / 100}%, paid by the newer order of a match</dd></div>
                    <div><dt className="text-ink-2">Deposit to dispute a result</dt><dd className="mt-1 font-mono text-ink">{amountText(market.bond, 'USDC')}</dd></div>
                  </dl>
                  {!trade.local && trade.exchange && <InkLink href={`${trade.explorer}/address/${trade.exchange}`} external>See the contract on the Arc explorer</InkLink>}
                </div>
              </details>
            </div>
            <aside className="sticky top-[calc(5rem+var(--net-bar))] hidden max-h-[calc(100dvh-6rem-var(--net-bar))] overflow-y-auto overscroll-contain rounded-[24px] scroll-quiet lg:block" aria-label="Trade">
              <TradePanel title={title} subtitle={subtitle} needsSignIn={false} onSignIn={() => {}}>{controls}</TradePanel>
            </aside>
          </div>
        </div>
      </PageContainer>
      <MobileTradeBar yes={centsText('YES')} no={centsText('NO')} label={isOpen ? 'Trade' : resolved ? 'Settlement' : 'Details'} onOpen={() => setPanelOpen(true)} />
      <Sheet open={panelOpen && sheet === null} onClose={() => setPanelOpen(false)} title={title} description={subtitle}>{controls}</Sheet>
      {sheet && (
        <ExchangeTradeSheet market={market} rules={rules} limits={limits} wallet={wallet} walletError={own.isError} initial={sheet} onChanged={refresh} onClose={() => { setSheet(null); refresh(); }} />
      )}
    </>
  );
}
