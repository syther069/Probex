'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import React from 'react';
import type { Hex } from 'viem';
import { actions, findWallets, nextPart, PAY_AT_ONCE, waitingWallets, type FoundWallets, type Waiting } from '@/lib/exchange/console';
import { fetchMarket, fetchTraders } from '@/lib/exchange/orders';
import type { Outcome } from '@/lib/exchange/types';
import { exactText } from '@/lib/exchange/words';
import { button } from '../ActionConfirm';
import { SignButton } from './Sign';
import { useConsole } from './useConsole';

const note = 'text-xs text-ink-2';

/** Who still waits for USDC. The exchange server pays by itself; when it does not, the owner can, and the amounts come from Arc either way. */
export default function PayOut({ id, outcome, locked }: { id: Hex; outcome: Outcome; locked: bigint }) {
  const { reader } = useConsole();
  const named = useQuery({
    queryKey: ['exchange-console', 'waiting', id, locked.toString()], enabled: Boolean(reader), refetchInterval: 10_000, retry: false,
    queryFn: async (): Promise<Waiting> => {
      // Asking for a final market also makes the server pay, if it can.
      void fetchMarket(id).catch(() => null);
      return waitingWallets(reader!, id, await fetchTraders(id), outcome, locked);
    },
  });
  // Without the server: the names once, on a click, and what each of them still gets again whenever a part is paid.
  const queries = useQueryClient();
  const place = ['exchange-console', 'found', id];
  const found = useQuery({
    queryKey: place, enabled: false, retry: false, staleTime: Infinity,
    queryFn: async (): Promise<Pick<FoundWallets, 'seen' | 'next'>> => {
      const { seen, next } = await findWallets(reader!, id, outcome, locked, queries.getQueryData(place));
      return { seen, next };
    },
  });
  const seen = found.data?.seen;
  const onArc = useQuery({
    queryKey: ['exchange-console', 'found-waiting', id, locked.toString(), seen?.length], enabled: Boolean(reader && seen), refetchInterval: 15_000, retry: 1,
    queryFn: () => waitingWallets(reader!, id, seen!, outcome, locked),
  });
  const list = named.data?.whole ? named.data : onArc.data ?? named.data;
  // While a failed question is asked again it counts as pending. The panel must stay, or a click on it is lost.
  const off = named.isError || (named.errorUpdateCount > 0 && !named.data);
  if (named.isPending && !off) return <p role="status" className={note}>Reading who still waits</p>;
  const parts = list ? Math.ceil(list.wallets.length / PAY_AT_ONCE) : 0;
  const { part, amount } = list ? nextPart(list) : { part: [], amount: 0n };
  return <div className="space-y-2">
    <p className="text-sm">{list?.whole ? `${list.wallets.length} ${list.wallets.length === 1 ? 'wallet waits' : 'wallets wait'} for ${exactText(list.due, 'USDC')}.` : `${exactText(locked, 'USDC')} still wait for their wallets.`}
      {off ? ' The exchange server does not answer, so it does not pay now.' : ' The exchange server pays by itself.'}</p>
    {list && !list.whole ? <p className="text-xs text-warning">Not every wallet is known: {list.wallets.length} of them, with {exactText(list.due, 'USDC')}. These can be paid already.</p> : null}
    {!list?.whole ? <button type="button" className={button('plain')} disabled={!reader || found.isFetching} onClick={() => void found.refetch()}>{found.isFetching ? 'Looking through the matches on Arc, up to two minutes' : !found.data ? 'Find the wallets on Arc' : found.data.next === null ? 'Look through all matches again' : 'Look further back on Arc'}</button> : null}
    {found.isError && !found.isFetching ? <p role="alert" className="text-xs text-danger">Arc did not answer. Try again in a moment.</p> : null}
    {part.length ? <>
      <p className={note}>{parts > 1 ? `If the server does not pay, you can, in ${parts} parts of at most ${PAY_AT_ONCE} wallets.` : 'If the server does not pay, you can.'} Any wallet can send it. Nobody is paid twice.</p>
      <SignButton key={part.join()} action={actions.payOut(id, part, amount)} label={parts > 1 ? `Pay the next ${part.length} of ${list!.wallets.length} wallets` : 'Pay everyone'} />
    </> : null}
  </div>;
}
