'use client';

import React, { useState } from 'react';
import { useAccount, usePublicClient, useReadContract, useWalletClient } from 'wagmi';
import type { Address, Hash } from 'viem';
import { Loader2, Scale } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { OUTCOME_TOKEN_V2_ABI } from '@/lib/contracts-v2';
import { MARKET_SETTLEMENT_ABI, SETTLEMENT_ORACLE_V2_ABI, type SettlementRequest } from '@/lib/settlement-oracle-abi';
import { settlementView, timeLeft, type SettlementView } from '@/lib/settlement-view';
import { sendDispute, sendFinalize } from '@/lib/market-trade';
import { formatUsdc, friendlyError } from '@/lib/v2-trade-ui';
import { useWallet } from '@/hooks/useWallet';
import { useProbexAccount } from '@/lib/account/useProbexAccount';
import { disputeCalls } from '@/lib/account/calls';
import { describeSendResult } from '@/lib/account/quote';
import { formatTime } from '@/lib/format-time';

const ZERO_KEY = `0x${'0'.repeat(64)}`;

/** Presentational part, kept separate so it can be tested without a wallet. */
export function SettlementPanel({ view, bond, now, busy, onDispute, onFinalize }: {
  view: SettlementView; bond: bigint | null; now: number; busy: boolean; onDispute?: () => void; onFinalize?: () => void;
}) {
  const until = view.disputeUntil ? new Date(view.disputeUntil * 1000) : null;
  return <section aria-labelledby="settlement-title" className="rounded-xl border border-rule bg-panel p-5 text-sm text-ink">
    <p className="flex items-center gap-2 text-xs text-ink-2"><Scale size={14} /> Settlement</p>
    <h2 id="settlement-title" className="mt-1 text-lg font-semibold">{view.headline}</h2>
    <p className="mt-1 text-ink-2">{view.detail}</p>
    {view.stage === 'proposed' && until ? <p className="mt-2 text-sm">
      {view.canDispute ? <>Can be disputed until <strong>{formatTime(until)}</strong> ({timeLeft(view.disputeUntil!, now)} left).</> : null}
    </p> : null}
    {view.canDispute && onDispute ? <div className="mt-3 rounded-xl border border-warning/30 bg-warning/5 p-3">
      <p className="text-xs text-warning">
        Think this result is wrong? You post {bond !== null ? formatUsdc(bond) : 'a bond'}. If the decision goes your way, you get it back.
        If not, it goes to the treasury. Only dispute with clear evidence from the stated source.
      </p>
      <button type="button" disabled={busy} onClick={onDispute}
        className="mt-2 inline-flex min-h-[40px] items-center gap-2 rounded-xl border border-warning/50 px-4 text-sm font-bold text-warning disabled:opacity-45">
        {busy ? <Loader2 size={14} className="animate-spin" /> : null} Dispute this result
      </button>
    </div> : null}
    {view.canFinalize && onFinalize ? <button type="button" disabled={busy} onClick={onFinalize}
      className="mt-3 inline-flex min-h-[40px] items-center gap-2 rounded-xl bg-cta px-4 text-sm font-bold text-on-cta disabled:opacity-45">
      {busy ? <Loader2 size={14} className="animate-spin" /> : null} Finalize result
    </button> : null}
  </section>;
}

/** Live settlement status for a V2 market, read from its oracle on chain. */
export default function SettlementStatus({ marketAddress, onChange }: { marketAddress: Address; onChange?: () => void }) {
  const trade = useTradeNetwork();
  const arcChain = trade.chain;
  const { address } = useAccount();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const { isWrongNetwork, switchChain } = useWallet();
  const [busy, setBusy] = useState(false);
  const probexAccount = useProbexAccount();
  const read = { chainId: arcChain.id, query: { refetchInterval: 15_000 } } as const;

  const { data: adapter } = useReadContract({ ...read, address: marketAddress, abi: MARKET_SETTLEMENT_ABI, functionName: 'oracleAdapter' });
  const { data: key } = useReadContract({ ...read, address: marketAddress, abi: MARKET_SETTLEMENT_ABI, functionName: 'oracleRequestKey' });
  const hasKey = Boolean(adapter && key && key !== ZERO_KEY);
  const { data: request, refetch } = useReadContract({
    ...read, address: adapter as Address, abi: SETTLEMENT_ORACLE_V2_ABI, functionName: 'getRequest', args: [key as Hash],
    query: { enabled: hasKey, refetchInterval: 15_000 },
  });
  const { data: bondToken } = useReadContract({ ...read, address: adapter as Address, abi: SETTLEMENT_ORACLE_V2_ABI, functionName: 'bondToken', query: { enabled: Boolean(adapter) } });

  const now = Math.floor(Date.now() / 1000);
  const req = hasKey && request ? request as unknown as SettlementRequest : null;
  // Undefined until Arc has answered: no key yet, or a key whose request is still loading.
  const known = key === ZERO_KEY || req !== null;
  const view = settlementView(known ? req : undefined, now, trade.settlement.singleOperator, trade.settlement.arbiterMultisig);

  async function send(label: string, fn: () => Promise<Hash>) {
    const hash = await fn();
    const receipt = await publicClient!.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error(`${label} failed on-chain.`);
  }

  async function disputeFromAccount() {
    if (!req || !adapter || !key || !bondToken) return;
    if (probexAccount.status !== 'signed-in') { window.dispatchEvent(new Event('probex:open-signin')); return; }
    setBusy(true);
    try {
      const r = await probexAccount.send(
        disputeCalls({ adapter: adapter as Address, bondToken: bondToken as Address, bond: req.bond, requestKey: key as Hash }));
      const m = describeSendResult(r);
      if (m.kind === 'success') { toast.success('Dispute filed. The arbiter will decide.'); await refetch(); onChange?.(); }
      else if (m.kind === 'reverted') toast.error(m.text);
      else toast(m.text);
    } catch (error) {
      toast.error(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }

  async function act(kind: 'dispute' | 'finalize') {
    if (!trade.live) return;
    if (kind === 'dispute' && trade.accounts) { await disputeFromAccount(); return; }
    if (isWrongNetwork) { switchChain?.({ chainId: arcChain.id }); return; }
    if (!walletClient || !address || !publicClient || !adapter || !key) { toast.error('Connect your wallet first.'); return; }
    setBusy(true);
    try {
      if (trade.version === 'v3') {
        if (!req) return;
        const ctx = { trade, market: marketAddress, publicClient, walletClient, account: address };
        if (kind === 'dispute') { await sendDispute(ctx, req.proposedPrice); toast.success('Dispute filed. The arbiter will decide.'); }
        else { await sendFinalize(ctx, req.proposedPrice); toast.success('Result finalized.'); }
      } else if (kind === 'dispute' && req) {
        const token = bondToken as Address;
        const allowance = await publicClient.readContract({ address: token, abi: OUTCOME_TOKEN_V2_ABI, functionName: 'allowance', args: [address, adapter as Address] });
        if (allowance < req.bond) {
          await send('Bond approval', () => walletClient.writeContract({ account: address, chain: arcChain, address: token, abi: OUTCOME_TOKEN_V2_ABI, functionName: 'approve', args: [adapter as Address, req.bond] }));
        }
        await send('Dispute', () => walletClient.writeContract({ account: address, chain: arcChain, address: adapter as Address, abi: SETTLEMENT_ORACLE_V2_ABI, functionName: 'disputeOutcome', args: [key as Hash] }));
        toast.success('Dispute filed. The arbiter will decide.');
      } else {
        await send('Finalize', () => walletClient.writeContract({ account: address, chain: arcChain, address: marketAddress, abi: MARKET_SETTLEMENT_ABI, functionName: 'settleResolution' }));
        toast.success('Result finalized.');
      }
      await refetch();
      onChange?.();
    } catch (error) {
      toast.error(friendlyError(error));
    } finally {
      setBusy(false);
    }
  }

  return <SettlementPanel view={view} bond={req?.bond ?? null} now={now} busy={busy}
    onDispute={() => void act('dispute')} onFinalize={() => void act('finalize')} />;
}
