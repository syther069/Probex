'use client';

import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import type { Hex } from 'viem';
import { actions, findWallets, PAY_AT_ONCE, waitingWallets, type Waiting } from '@/lib/exchange/console';
import { fetchMarket, fetchTraders } from '@/lib/exchange/orders';
import type { Outcome } from '@/lib/exchange/types';
import { exactText } from '@/lib/exchange/words';
import { button } from '../ActionConfirm';
import { SignButton } from './Sign';
import { useConsole } from './useConsole';

const note = 'text-xs text-ink-2';

/** Who still waits for USDC. The exchange server pays by itself; when it does not, the owner can, and the amounts come from Arc either way. */
export default function PayOut({ id, outcome, locked }: { id: Hex; outcome: Outcome; locked: bigint }) {
  const [looking, setLooking] = useState(false);
  const [onArc, setOnArc] = useState<Waiting | null>(null);
  const [problem, setProblem] = useState('');
  const { reader } = useConsole();
  const named = useQuery({
    queryKey: ['exchange-console', 'waiting', id, locked.toString()], enabled: Boolean(reader), refetchInterval: 10_000, retry: false,
    queryFn: async (): Promise<Waiting> => {
      // Asking for a final market also makes the server pay, if it can.
      void fetchMarket(id).catch(() => null);
      return waitingWallets(reader!, id, await fetchTraders(id), outcome, locked);
    },
  });
  const find = async () => {
    if (!reader) return;
    setLooking(true); setProblem('');
    try { setOnArc(await findWallets(reader, id, outcome, locked)); } catch { setProblem('Arc did not answer. Try again in a moment.'); } finally { setLooking(false); }
  };
  const list = named.data?.whole || !onArc ? named.data : onArc;
  // While a failed question is asked again it counts as pending. The panel must stay, or a click on it is lost.
  const off = named.isError || (named.errorUpdateCount > 0 && !named.data);
  if (named.isPending && !off) return <p role="status" className={note}>Reading who still waits</p>;
  const parts = list ? Math.ceil(list.wallets.length / PAY_AT_ONCE) : 0;
  const part = list?.wallets.slice(0, PAY_AT_ONCE) ?? [];
  const theirs = (list?.amounts.slice(0, PAY_AT_ONCE) ?? []).reduce((a, b) => a + b, 0n);
  return <div className="space-y-2">
    <p className="text-sm">{list?.whole ? `${list.wallets.length} ${list.wallets.length === 1 ? 'wallet waits' : 'wallets wait'} for ${exactText(list.due, 'USDC')}.` : `${exactText(locked, 'USDC')} still wait for their wallets.`}
      {off ? ' The exchange server does not answer, so it does not pay now.' : ' The exchange server pays by itself.'}</p>
    {list && !list.whole ? <p className="text-xs text-warning">Not every wallet is known: {list.wallets.length} of them, with {exactText(list.due, 'USDC')}. These can be paid already.</p> : null}
    {!list?.whole ? <button type="button" className={button('plain')} disabled={looking} onClick={() => void find()}>{looking ? 'Looking through the matches on Arc' : 'Find the wallets on Arc'}</button> : null}
    {problem ? <p role="alert" className="text-xs text-danger">{problem}</p> : null}
    {part.length ? <>
      <p className={note}>{parts > 1 ? `If the server does not pay, you can, in ${parts} parts of at most ${PAY_AT_ONCE} wallets.` : 'If the server does not pay, you can.'} Any wallet can send it. Nobody is paid twice.</p>
      <SignButton key={part.join()} action={actions.payOut(id, part, theirs)} label={parts > 1 ? `Pay the next ${part.length} of ${list!.wallets.length} wallets` : 'Pay everyone'} />
    </> : null}
  </div>;
}
