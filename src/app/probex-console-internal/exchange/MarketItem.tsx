'use client';

import { useQuery } from '@tanstack/react-query';
import React, { useState, type ReactNode } from 'react';
import { encodeFunctionData, type Hex } from 'viem';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { formatRemaining } from '@/components/ui/Countdown';
import { actions, arbiterFrom, callData, disputeEnds, HELD_BOND, lastCall, outcomeNumber, RESULT_WORDS, STAGE_TITLE, type Role, type Row, type Stage } from '@/lib/exchange/console';
import type { Outcome } from '@/lib/exchange/types';
import { exactText } from '@/lib/exchange/words';
import { USDC_ABI } from '@/lib/usdc';
import { unixTime } from '../ConsoleShell';
import PayOut from './PayOut';
import { CallToCopy, SignButton } from './Sign';
import { useConsole } from './useConsole';

const note = 'text-xs text-ink-2';
const TONE: Record<Stage, ChipTone> = {
  unknown: 'warning', trading: 'neutral', closing: 'neutral', unused: 'neutral', propose: 'warning', late: 'danger', expired: 'danger', window: 'info', finalize: 'success', early: 'neutral', disputed: 'danger', pay: 'success', bond: 'warning', done: 'neutral',
};
export const RESULT_NAME: Record<Outcome, string> = { yes: 'YES', no: 'NO', cancelled: 'Cancelled' };
export const RESULT_TONE: Record<Outcome, ChipTone> = { yes: 'yes', no: 'no', cancelled: 'neutral' };

/** A moment, counted from Arc's own time. */
function Moment({ text, at }: { text: string; at: number }) {
  const now = useConsole().arc?.now ?? 0;
  return <li>{text} <time dateTime={new Date(at * 1_000).toISOString()} className="font-semibold text-ink">{at > now ? `in ${formatRemaining((at - now) * 1_000)}` : 'now'}</time> ({unixTime(at)} UTC)</li>;
}

function Moments({ row: { market: m, words, stage } }: { row: Row }) {
  const closes = m.closeTime || words?.closeTime || 0;
  return <ul className={`space-y-0.5 ${note}`}>
    {(stage === 'trading' || stage === 'closing') && closes ? <Moment text="A result can be proposed" at={closes} /> : null}
    {stage === 'propose' ? <><Moment text="The last moment for a result is" at={lastCall(m)} /><Moment text="Without one it can be cancelled" at={m.cancelTime} /></> : null}
    {stage === 'window' ? <Moment text="The dispute window ends" at={disputeEnds(m)} /> : null}
    {stage === 'early' ? <Moment text="The arbiter can rule" at={disputeEnds(m)} /> : null}
    {stage === 'early' || stage === 'disputed' ? <Moment text="Without a ruling anyone can cancel it" at={m.cancelTime} /> : null}
    {stage === 'late' ? <Moment text="It can be cancelled" at={m.cancelTime} /> : null}
  </ul>;
}

/** The result as the owner chooses it. It starts empty: no reading and no earlier choice fills it in. */
function Choose({ label, children }: { label: string; children: (outcome: Outcome) => ReactNode }) {
  const [outcome, setOutcome] = useState<Outcome | ''>('');
  return <div className="space-y-3">
    <label className="block text-xs">{label}
      <select className="mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm text-ink outline-none focus:border-ink" value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome | '')}>
        <option value="">Choose</option>
        {(['yes', 'no', 'cancelled'] as const).map((o) => <option key={o} value={o}>{RESULT_WORDS[o]}</option>)}
      </select>
    </label>
    {outcome ? <React.Fragment key={outcome}>{children(outcome)}</React.Fragment> : null}
  </div>;
}

/** Anyone can dispute a proposal by paying the bond. This page has no button for it: it shows the two calls. */
function HowToDispute({ row }: { row: Row }) {
  const { exchange, usdc } = useTradeNetwork();
  if (!exchange) return null;
  const { bond } = row.market;
  return <details className="text-xs"><summary className="cursor-pointer text-ink-2">Is the proposal wrong? How to dispute it</summary>
    <div className="mt-2 space-y-2">
      <p className={note}>Any wallet can dispute it until the window ends. It pays a bond of {exactText(bond, 'USDC')} and gets it back when the arbiter rules differently. It takes two transactions, in this order. After that the arbiter decides.</p>
      <CallToCopy name="First: allow the bond" to={usdc} signature="approve(address spender, uint256 amount)" values={[['spender', exchange], ['amount', bond.toString()]]} data={encodeFunctionData({ abi: USDC_ABI, functionName: 'approve', args: [exchange, bond] })} />
      <CallToCopy name="Then: dispute" to={exchange} signature="dispute(bytes32 marketId)" values={[['marketId', row.id]]} data={callData('dispute', [row.id])} />
    </div>
  </details>;
}

/** From when the connected arbiter may rule. Undefined: not read yet. Null: it cannot be read. */
function useArbiterFrom(): number | null | undefined {
  const { exchange } = useTradeNetwork();
  const { account, roles, reader } = useConsole();
  const asked = useQuery({ queryKey: ['exchange-console', 'arbiter-from', exchange, account], enabled: Boolean(reader && account && roles?.includes('ARBITER')), refetchInterval: 60_000, retry: 1, queryFn: () => arbiterFrom(reader!, account!) });
  return asked.data ?? (asked.errorUpdateCount > 0 ? null : undefined);
}

/** The chosen ruling: the call to copy at any time, with the time from which Arc takes it, and the button only from then on. */
export function Ruling({ row: { id, words, market }, outcome, now, roles, from }: { row: Row; outcome: Outcome; now: number; roles: Role[] | undefined; from: number | null | undefined }) {
  const { exchange } = useTradeNetwork();
  if (!exchange || !market.outcome) return null;
  const opens = disputeEnds(market);
  let button: ReactNode;
  if (!roles?.includes('ARBITER')) button = <p className={note}>Your connected wallet does not have the ARBITER role, so there is no button here.</p>;
  else if (now < opens) button = null;
  else if (from === undefined) button = <p role="status" className={note}>Reading from when your wallet may rule</p>;
  else if (from !== null && now < from) button = <p className="text-xs text-warning">Your wallet was named as an arbiter not long ago. It can rule from {unixTime(from)} UTC.</p>;
  else button = <SignButton action={actions.rule(id, words, outcome, market.outcome)} tone="primary" label={`Rule ${RESULT_NAME[outcome]}`} />;
  return <div className="space-y-3">
    {now < opens ? <p className="text-xs text-warning">Arc refuses it before {unixTime(opens)} UTC, when the time to dispute is over. Copy it now if you like, and send it after that.</p> : null}
    <CallToCopy name="The ruling" to={exchange} signature="rule(bytes32 marketId, uint8 outcome)" values={[['marketId', id], [`outcome (${RESULT_NAME[outcome]})`, String(outcomeNumber(outcome))]]} data={callData('rule', [id, outcomeNumber(outcome)])} />
    <p className={note}>An arbiter that was named after the start waits 2 days before its first ruling.</p>
    {button}
  </div>;
}

function Disputed({ row }: { row: Row }) {
  const { arc, roles } = useConsole();
  const from = useArbiterFrom();
  const { market } = row;
  return <div className="space-y-3">
    <p className={note}>{market.disputer} disputed the proposed result with a bond of {exactText(market.bond, 'USDC')}. Only the arbiter can rule. When the arbiter is a Safe, choose the ruling and copy the values into it.</p>
    <Choose label="Ruling">{(outcome) => <Ruling row={row} outcome={outcome} now={arc?.now ?? 0} roles={roles} from={from} />}</Choose>
  </div>;
}

function HeldBond({ row: { id, words, market: m } }: { row: Row }) {
  const now = useConsole().arc?.now ?? 0;
  const anyone = now >= m.bondHeldAt + HELD_BOND;
  return <div className="space-y-2">
    <p className={note}>The market was cancelled while a dispute was open, so its bond of {exactText(m.bond, 'USDC')} is kept. The arbiter decides where it goes. From {unixTime(m.bondHeldAt + HELD_BOND)} UTC anyone can send it back to the wallet that disputed.</p>
    <SignButton action={actions.releaseBond(id, words, true, m.bond, m.disputer, anyone)} />
    <SignButton action={actions.releaseBond(id, words, false, m.bond, m.disputer, false)} tone="danger" />
  </div>;
}

/** The one next step of a market. */
function NextStep({ row }: { row: Row }): ReactNode {
  const { id, words, market: m, stage } = row;
  if (stage === 'propose') return <Choose label="Result">{(outcome) => <SignButton action={actions.propose(id, words, outcome, m.disputeWindow)} tone="primary" label={`Propose ${RESULT_NAME[outcome]}`} />}</Choose>;
  if (stage === 'window') return <HowToDispute row={row} />;
  if (stage === 'finalize' && m.outcome) return <SignButton action={actions.finalize(id, words, m.outcome)} tone="primary" />;
  if (stage === 'expired') return <>
    <p className={note}>Nobody settled this market in time. Cancelling it makes every token pay 0.50 USDC, YES and NO alike.</p>
    <SignButton action={actions.cancelExpired(id, words)} tone="danger" />
    {m.status === 'disputed' ? <><p className={note}>Until somebody cancels it, the arbiter can still rule.</p><Disputed row={row} /></> : null}
  </>;
  if (stage === 'early' || stage === 'disputed') return <Disputed row={row} />;
  if (stage === 'late') return <p className={note}>The exchange takes no result any more, because the dispute window and the ruling would not fit. At its last moment it can be cancelled, and every token then pays 0.50 USDC.</p>;
  if (stage === 'unused') return <p className={note}>Nobody has anything in this market. It needs no result, and the contract does not know it.</p>;
  if (stage === 'unknown') return <p className={note}>The contract does not know this id: either nobody ever traded in it, or the id is wrong.</p>;
  return null;
}

/** One market: the question, when what happens, its proposed or final result, and the next step. `advice` comes from our site, never from Arc. */
export default function MarketItem({ row, advice }: { row: Row; advice?: ReactNode }) {
  const { id, words, market: m, stage } = row;
  const after = m.status !== 'none' && stage !== 'trading' && stage !== 'closing';
  return <article className="space-y-3 border-t border-rule pt-4 text-sm first-of-type:border-t-0 first-of-type:pt-0">
    <div className="space-y-1">
      <Chip tone={TONE[stage]}>{STAGE_TITLE[stage]}</Chip>
      <h3 className="font-semibold">{words?.question ?? 'The question is not known here'}</h3>
    </div>
    <Moments row={row} />
    {words ? <>
      <p className="text-xs">{words.rule}</p>
      <p className={note}>If unclear: {words.ifUnclear}</p>
    </> : <p className="text-xs font-bold text-danger">Only the id is known here. The exchange server did not give the question, the rule and the source.</p>}
    <p className={note}>
      {words ? <>Source: <a className="underline" href={words.sourceUrl} target="_blank" rel="noopener noreferrer nofollow">{words.sourceName}</a> · </> : null}
      Results from {unixTime(m.closeTime || words?.closeTime || 0)} UTC · {exactText(m.locked, 'USDC')} locked
      <span className="mt-0.5 block font-mono [overflow-wrap:anywhere]">{id}</span>
    </p>
    {m.outcome ? <p className="flex items-center gap-2"><span className="text-ink-2">{m.status === 'final' ? 'Result' : 'Proposed on Arc'}</span><Chip tone={RESULT_TONE[m.outcome]}>{RESULT_NAME[m.outcome]}</Chip></p> : null}
    {after && stage !== 'done' && stage !== 'pay' && stage !== 'bond' ? advice ?? <p className={note}>{words ? 'Nothing read the source for this market. Read it yourself.' : null}</p> : null}
    <NextStep row={row} />
    {stage === 'pay' && m.outcome ? <PayOut id={id as Hex} outcome={m.outcome} locked={m.locked} /> : null}
    {m.bondHeldAt > 0 ? <HeldBond row={row} /> : null}
  </article>;
}
