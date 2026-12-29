'use client';

import React, { useState } from 'react';
import toast from 'react-hot-toast';
import { useNetwork } from '@/components/network/NetworkProvider';
import CopyButton from '@/components/ui/CopyButton';
import WalletModal from '@/components/wallet/WalletModal';
import { shortAddress } from '@/lib/account/format';
import { checkAgain, prepare, send, type Action, type Role, type Sent } from '@/lib/exchange/console';
import { friendlyError } from '@/lib/v2-trade-ui';
import { button } from '../ActionConfirm';
import { useConsole, useWrongNetwork } from './useConsole';

const note = 'text-xs text-ink-2';
const ROLE_TEXT: Record<Role, string> = {
  OPERATOR: 'sends the matches', PROPOSER: 'proposes results', ARBITER: 'rules on disputes', PAUSER: 'pauses and lowers limits', ADMIN: 'gives the roles and raises limits',
};

/** Which wallet signs, and what it may do. The passkey opened this page; it signs nothing here. */
export function SigningWallet() {
  const [open, setOpen] = useState(false);
  const { account, roles } = useConsole();
  const { wrong, name, change } = useWrongNetwork();
  const site = useNetwork();
  return <div className="space-y-1.5 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-ink-2">Your wallet</span>
      {account ? <><span className="font-mono">{shortAddress(account)}</span><CopyButton value={account} label="your address" /></> : <button type="button" className={button('primary')} onClick={() => setOpen(true)}>Connect wallet</button>}
      {account && wrong ? <button type="button" className={button('primary')} onClick={change}>Switch to {name}</button> : null}
    </div>
    <p className={note}>{!account ? 'Every action here is a transaction that you sign in your own wallet. The passkey only opens this page.'
      : roles === undefined ? 'The roles of this wallet are not read yet.'
        : roles.length ? `Role on the exchange: ${roles.map((r) => `${r}, which ${ROLE_TEXT[r]}`).join('; ')}.`
          : 'This wallet has no role on the exchange. It can still do what anyone can: finalize, cancel what is past its last moment, pay and send the fees.'}</p>
    {account ? <p className={note}>The roles belong to different wallets. Change the account in your wallet to change what you can do here.</p> : null}
    {account && site.network !== 'mainnet' ? <p className={note}>The bar at the top of the site is about {site.config.name}, which the site shows now. For this console your wallet belongs on {name}.</p> : null}
    <WalletModal isOpen={open} onClose={() => setOpen(false)} />
  </div>;
}

/**
 * One transaction of the owner. The first click checks everything and shows what will be signed, the second asks the wallet
 * once. While nobody knows whether it arrived, it is not called failed, and Arc is asked again before a second try.
 */
export function SignButton({ action, tone = 'plain', label = action.label }: { action: Action; tone?: 'primary' | 'plain' | 'danger'; label?: string }) {
  const [asked, setAsked] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [result, setResult] = useState<Sent | null>(null);
  const [problem, setProblem] = useState('');
  /** Arc was asked again after an unclear answer, so a second try may be offered. */
  const [looked, setLooked] = useState(false);
  const { clients, reader, account, roles, refresh, busy, setBusy } = useConsole();
  if (!account) return <p className={note}>{label}: connect {action.role ? `the wallet with the ${action.role} role` : 'a wallet'} first.</p>;
  if (action.role && roles && !roles.includes(action.role)) return <p className={note}>{label}: needs the {action.role} role, which your connected wallet does not have.</p>;

  const run = async (what: string, act: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setWorking(what); setProblem('');
    try { await act(); } catch (error) { setAsked(false); setProblem(friendlyError(error)); } finally { setBusy(false); setWorking(null); refresh(); }
  };
  const show = (sent: Sent) => {
    setAsked(false); setResult(sent); setLooked(false);
    // The market moves to another part of the page, and this button goes with it. The toast stays in view.
    if (sent.state === 'done') toast.success(sent.text, { duration: 10_000 }); else toast(sent.text, { duration: 20_000 });
  };
  const check = () => run('Checking', async () => { if (clients) { await prepare(clients, action); setResult(null); setAsked(true); } });
  const sign = () => run('Waiting for your wallet and for Arc', async () => { if (clients) show(await send(clients, action)); });
  const look = () => run('Asking Arc', async () => {
    if (!reader) return;
    const sent = await checkAgain(reader, action, result?.hash ?? null);
    if (sent.state === 'unknown') { setResult(sent); setLooked(true); } else show(sent);
  });

  return <div className={asked || result || problem ? 'w-full space-y-2' : ''}>
    {asked ? <div role="group" aria-label={`Confirm: ${label}`} className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
      {action.warning ? <p role="alert" className="font-bold text-danger">{action.warning}</p> : null}
      <dl className="space-y-1">{action.summary.map(([name, value]) => <div key={name} className="break-words">
        <dt className="inline text-ink-2">{name}: </dt><dd className="inline text-ink">{value}</dd>
      </div>)}</dl>
      <div className="flex gap-2">
        <button type="button" className={button('primary')} disabled={busy} onClick={() => void sign()}>{working ? 'Working' : 'Sign in your wallet'}</button>
        <button type="button" className={button('plain')} disabled={busy} onClick={() => setAsked(false)}>Back</button>
      </div>
    </div> : result?.state === 'done' ? null : <div className="flex flex-wrap gap-2">
      {result?.state === 'unknown' ? <button type="button" className={button('primary')} disabled={busy} onClick={() => void look()}>{working ?? 'Check again'}</button> : null}
      {result?.state !== 'unknown' || looked ? <button type="button" className={button(tone)} disabled={busy || !clients} onClick={() => void check()}>{working ?? label}</button> : null}
    </div>}
    {asked && working ? <p role="status" className={note}>{working}. This can take up to a minute; keep the page open.</p> : null}
    {result ? <p role="status" className="text-xs text-ink [overflow-wrap:anywhere]">{result.text}{result.hash ? ` Transaction ${result.hash}` : ''}</p> : null}
    {problem ? <p role="alert" className="text-xs text-danger [overflow-wrap:anywhere]">{problem}</p> : null}
  </div>;
}

/** A call for a wallet that is not connected here, such as a Safe: every value to be copied, and the whole call as data. */
export function CallToCopy({ to, name, signature, values, data }: { to: string; name: string; signature: string; values: [string, string][]; data: string }) {
  const lines: [string, string][] = [['Contract', to], ['Function', signature], ...values, ['Value in USDC', '0'], ['Or the whole call as data', data]];
  return <dl aria-label={name} className="space-y-1.5 rounded-lg border border-rule bg-sunken/60 p-3 text-xs">
    {lines.map(([label, value]) => <div key={label} className="flex items-start gap-2">
      <CopyButton value={value} label={label} />
      <div className="min-w-0"><dt className="text-ink-2">{label}</dt><dd className="font-mono text-ink [overflow-wrap:anywhere]">{value}</dd></div>
    </div>)}
  </dl>;
}
