'use client';

import { useQuery } from '@tanstack/react-query';
import React, { useState, type ReactNode } from 'react';
import { formatUnits, isAddress, type Address, type Hex } from 'viem';
import Chip from '@/components/ui/Chip';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { actions, limitsProblem, rolesOf, unpaidOf, type Limits } from '@/lib/exchange/console';
import type { ExchangeHealth, ExchangeMarket } from '@/lib/exchange/types';
import { exactText } from '@/lib/exchange/words';
import { parseUsdc } from '@/lib/v2-trade-ui';
import { Section, Table, unixTime } from '../ConsoleShell';
import { ArcNote, Missing, WordsNote } from './Settlement';
import { SignButton, SigningWallet } from './Sign';
import { ConsoleState, useAnswer, useConsole, useMarketList, type Answer } from './useConsole';

const note = 'text-xs text-ink-2';
const usdcText = (raw: bigint) => exactText(raw, 'USDC');
/** Below this the operator wallet needs USDC soon. A match costs it a small part of one USDC. */
const LOW = 10n ** 18n;
/** The server reads the events when somebody asks, so an older history means that it cannot. */
const OLD_HISTORY = 60;

const word = (paused: boolean | undefined) => (paused === true ? 'Paused' : paused === false ? 'Matching' : 'Unknown');
/** When a state was not read just now, both buttons are there: stopping must not depend on this page's reading. */
const usePaused = (read: (c: NonNullable<ReturnType<typeof useConsole>['arc']>) => boolean | undefined) => { const { arc, old } = useConsole(); return arc && !old ? read(arc) : undefined; };

function Everything() {
  const paused = usePaused((a) => a.paused);
  return <Section title="All markets">
    <p className={note}>A pause stops new matches. Results, payouts, cancelling orders and turning pairs back into USDC go on.</p>
    <p className="text-sm">Now: <strong>{word(paused)}</strong></p>
    <div className="flex flex-wrap gap-2">
      {paused !== true ? <SignButton action={actions.pause(true)} tone="danger" /> : null}
      {paused !== false ? <SignButton action={actions.pause(false)} /> : null}
    </div>
  </Section>;
}

function OneMarket({ id, words }: { id: Hex; words: ExchangeMarket | null }) {
  const paused = usePaused((a) => a.markets.get(id)?.paused);
  return <div className="space-y-2 border-t border-rule pt-3 text-sm first-of-type:border-t-0 first-of-type:pt-0">
    <p className="font-medium [overflow-wrap:anywhere]">{words?.question ?? `The question is not known here: ${id}`}</p>
    <p className={note}>Now: <strong className="text-ink">{word(paused)}</strong></p>
    <div className="flex flex-wrap gap-2">
      {paused !== true ? <SignButton action={actions.pauseMarket(id, words, true)} tone="danger" /> : null}
      {paused !== false ? <SignButton action={actions.pauseMarket(id, words, false)} /> : null}
    </div>
  </div>;
}

/** Only markets that can still have a match, or that were left paused. */
function EachMarket({ ids, words, known }: { ids: Hex[]; words: Map<Hex, ExchangeMarket>; /** The list came from the server, now or earlier. */ known: boolean }) {
  const { arc } = useConsole();
  const shown = ids.filter((id) => {
    const on = arc?.markets.get(id); const ends = words.get(id)?.tradingEnds ?? on?.closeTime ?? 0;
    return !arc || !on || on.paused || ((on.status === 'none' || on.status === 'open') && arc.now < ends);
  });
  return <Section title="One market">
    {shown.length === 0 ? <p className="text-sm text-ink-2">{known ? 'No market is open for matches now.' : 'Which markets there are is not known here. The pause above stops all of them.'}</p> : shown.map((id) => <OneMarket key={id} id={id} words={words.get(id) ?? null} />)}
  </Section>;
}

const FIELDS = [['order', 'One order, USDC'], ['market', 'One market, USDC'], ['total', 'All markets, USDC']] as const;
const plain = (raw: bigint) => formatUnits(raw, 6);

function LowerLimits({ now }: { now: Limits }) {
  const [typed, setTyped] = useState<Record<keyof Limits, string>>({ order: plain(now.order), market: plain(now.market), total: plain(now.total) });
  const next = { order: parseUsdc(typed.order), market: parseUsdc(typed.market), total: parseUsdc(typed.total) };
  const whole = next.order !== null && next.market !== null && next.total !== null ? next as Limits : null;
  const problem = whole ? limitsProblem(whole, now) : 'Type amounts such as 250 or 99.5.';
  return <div className="space-y-2">
    <div className="grid gap-2 sm:grid-cols-3">{FIELDS.map(([name, label]) => <label key={name} className="block text-xs">{label}
      <input className="mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm text-ink outline-none focus:border-ink" inputMode="decimal" autoComplete="off" value={typed[name]} onChange={(e) => setTyped((all) => ({ ...all, [name]: e.target.value }))} />
    </label>)}</div>
    {whole && !problem ? <SignButton key={Object.values(typed).join()} action={actions.lowerLimits(whole, now)} tone="danger" /> : <p className={note}>{problem}</p>}
  </div>;
}

function LimitsAndTreasury() {
  const { arc } = useConsole();
  if (!arc) return null;
  const { limits, raise, treasury, newTreasury, money } = arc;
  return <>
    <Section title="Limits">
      <Table head={['', 'Limit now', 'Raise on its way']} empty="" rows={FIELDS.map(([name, label]) => [label.replace(', USDC', ''), usdcText(limits[name]), raise ? usdcText(raise.limits[name]) : 'None'])} />
      {raise ? <p className="text-xs text-warning">The admin asked for a raise. It can be applied from {unixTime(raise.at)} UTC. Lowering a limit drops it.</p> : null}
      <p className={note}>Here a limit only goes down, at once. Raising one and changing the treasury belong to the admin and take 2 days.</p>
      <LowerLimits key={Object.values(limits).join()} now={limits} />
    </Section>
    <Section title="Fees">
      <p className="text-sm">{usdcText(money.fees)} wait for the treasury, <span className="font-mono text-xs [overflow-wrap:anywhere]">{treasury}</span>.</p>
      {newTreasury ? <p className="text-xs text-warning">A new treasury is on its way: <span className="font-mono [overflow-wrap:anywhere]">{newTreasury.address}</span>. It can accept from {unixTime(newTreasury.at)} UTC.</p> : null}
      {money.fees > 0n ? <SignButton key={money.fees.toString()} action={actions.sendFees(money.fees, treasury)} /> : <p className={note}>There is nothing to send.</p>}
    </Section>
  </>;
}

function Money({ words }: { words: Map<Hex, ExchangeMarket> }) {
  const { arc } = useConsole();
  if (!arc) return null;
  const { money: m, limits } = arc;
  const short = m.held < m.owed;
  const biggest = [...arc.markets].reduce<[Hex, bigint] | null>((most, [id, x]) => (x.locked > (most?.[1] ?? 0n) ? [id, x.locked] : most), null);
  return <Section title="USDC">
    {short ? <p role="alert" className="text-sm font-bold text-danger">The exchange holds {usdcText(m.owed - m.held)} less than it owes. Pause all markets and look into it.</p>
      : <p className="text-sm">The exchange holds everything it owes.</p>}
    <Table head={['', 'USDC']} empty="" rows={[
      ['Held by the exchange', usdcText(m.held)], ['Owed in all', usdcText(m.owed)], ['Locked in markets', `${usdcText(m.locked)} of at most ${usdcText(limits.total)}`],
      ['The most in one market', biggest ? <span key="b">{usdcText(biggest[1])} of at most {usdcText(limits.market)}<span className="block text-xs text-ink-2">{words.get(biggest[0])?.question ?? biggest[0]}</span></span> : 'Nothing is locked'],
      ['Bonds of disputes', usdcText(m.bonds)], ['Kept for wallets that USDC refused', usdcText(m.kept)], ['Fees', usdcText(m.fees)],
    ]} />
  </Section>;
}

/** USDC refused a payment, so the exchange keeps it. Anyone can send it again, and it can only go to that wallet. */
function KeptForWallets() {
  const [text, setText] = useState('');
  const { arc, reader } = useConsole();
  const kept = arc?.money.kept ?? 0n;
  const wallet = isAddress(text.trim(), { strict: false }) ? text.trim() as Address : null;
  const amount = useQuery({ queryKey: ['exchange-console', 'unpaid', wallet, kept.toString()], enabled: Boolean(reader && wallet && kept > 0n), retry: 1, queryFn: () => unpaidOf(reader!, wallet!) });
  if (kept === 0n) return null;
  return <Section title="Refused payments">
    <p className="text-sm">{usdcText(kept)} are kept, because USDC refused the payment.</p>
    <p className={note}>USDC does that for a blocked address. When the wallet is free again, anyone can send it what is kept. Type the wallet to see its amount.</p>
    <label className="block text-xs">Wallet
      <input className="mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 font-mono text-sm text-ink outline-none focus:border-ink" value={text} autoComplete="off" spellCheck={false} placeholder="0x" onChange={(e) => setText(e.target.value)} />
    </label>
    {!wallet ? null : amount.data === undefined ? <p role="status" className={note}>{amount.isError ? 'Arc did not answer. Try again in a moment.' : 'Reading what is kept for this wallet'}</p>
      : amount.data === 0n ? <p className={note}>Nothing is kept for this wallet.</p>
        : <><p className="text-sm">{usdcText(amount.data)} are kept for this wallet.</p><SignButton key={wallet} action={actions.sendUnpaid(wallet, amount.data)} tone="primary" /></>}
  </Section>;
}

const age = (seconds: number) => (seconds < 120 ? `${seconds} seconds` : seconds < 7_200 ? `${Math.floor(seconds / 60)} minutes` : `${Math.floor(seconds / 3_600)} hours`);

function Server({ health }: { health: ExchangeHealth | null | undefined }) {
  const { reader } = useConsole();
  const { chain, exchange, local } = useTradeNetwork();
  const operator = health?.operator;
  const wallet = useQuery({
    queryKey: ['exchange-console', 'operator', exchange, operator], enabled: Boolean(reader && operator), refetchInterval: 60_000, retry: 1,
    queryFn: async () => ({ left: await reader!.publicClient.getBalance({ address: operator! }), right: (await rolesOf(reader!, operator!)).includes('OPERATOR') }),
  });
  if (health === undefined) return <Section title="Exchange server"><p role="status" className={note}>Asking the exchange server</p></Section>;
  if (!health) return <Section title="Exchange server">
    <p className="text-sm"><Chip tone="danger">Does not answer</Chip></p>
    <p className={note}>Without it there are no new orders, no matches and no payouts by themselves. Pausing, proposing, finalizing and paying still work from this console. Its operator wallet is not known until it answers. Reload the page to ask it again.</p>
  </Section>;
  const same = health.chainId === chain.id && health.exchange.toLowerCase() === exchange?.toLowerCase();
  const fresh = health.historyAge !== null && health.historyAge <= OLD_HISTORY;
  return <Section title="Exchange server">
    <p className="text-sm"><Chip tone={same ? 'success' : 'danger'}>{same ? 'Answers' : 'Is for another exchange'}</Chip> <span className="text-ink-2">when this page was loaded</span></p>
    <p className={fresh ? note : 'text-xs font-bold text-warning'}>{health.historyAge === null ? 'It has not read the history of the exchange yet. After a start that takes a while. Until then it does not pay everybody.' : `Its history was ${age(health.historyAge)} old.${fresh ? '' : ' It could not read Arc in that time.'}`}</p>
    {health.tradingWallets === undefined ? null : <p className="text-sm">{health.tradingWallets === null ? 'Every wallet may trade.' : `${health.tradingWallets} ${health.tradingWallets === 1 ? 'wallet' : 'wallets'} may trade.`}</p>}
    <p className="text-sm">Operator wallet: <span className="font-mono text-xs [overflow-wrap:anywhere]">{health.operator}</span></p>
    {wallet.data && !wallet.data.right ? <p role="alert" className="text-xs font-bold text-danger">This wallet does not have the OPERATOR role, so no match can go through.</p> : null}
    <p className="text-sm">{wallet.data ? <>Left for network fees: <strong>{usdcText(wallet.data.left / 10n ** 12n)}</strong></> : wallet.isError ? 'What it has left for network fees could not be read.' : 'Reading what it has left for network fees'}</p>
    {wallet.data && wallet.data.left < LOW ? <p role="alert" className="text-xs font-bold text-danger">That is low. Send USDC on {chain.name} to the operator wallet, or matches and payouts stop.</p> : null}
    {local ? <p className={note}>On this local copy network fees are paid in test coins of the private chain, not in USDC.</p> : null}
  </Section>;
}

/** Pause, limits and fees, and whether everything works. Only the last section waits for the exchange server. */
export default function Controls({ children, ...first }: Answer & { children?: ReactNode }) {
  const { sent, health, later } = useAnswer(first);
  const { words, since, ids, add } = useMarketList(sent);
  const asking = sent === undefined;
  return <ConsoleState ids={ids}>
    <Section title="Who signs"><SigningWallet /></Section>
    <ArcNote />
    <Everything />
    <WordsNote since={since} asking={asking} />
    <Missing ids={ids} asking={asking} onFound={add} />
    <EachMarket ids={ids} words={words} known={since !== ''} />
    <Money words={words} />
    <KeptForWallets />
    <LimitsAndTreasury />
    <Server health={health} />
    {later(children)}
  </ConsoleState>;
}
