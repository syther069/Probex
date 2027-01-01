'use client';

import React, { useState } from 'react';
import { deskMessage, linksIn, readCopied } from '@/lib/exchange/desk';
import type { Form } from '@/lib/exchange/listing';
import { button } from '../ActionConfirm';

const note = 'text-xs text-ink-2';
const FIELD: Record<string, string> = { question: 'the question', rule: 'the rule', ifUnclear: 'what happens when the result is unclear', sourceName: 'the name of the source', sourceUrl: 'the address of the source' };

/** Asks this site for one testnet market, as a form. Throws the sentence to show. */
async function load(base: string, link: string): Promise<{ form: Form; remark: string | null; ended: boolean }> {
  const response = await fetch(`${base}/exchange/copy`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link }), credentials: 'same-origin' }).catch(() => null);
  const json: unknown = await response?.json().catch(() => null);
  if (response?.status === 404 && !(json as { error?: unknown } | null)?.error) throw new Error('You are signed out. Sign in again.');
  if (!response?.ok) throw new Error(deskMessage((json as { error?: unknown } | null)?.error));
  const copied = readCopied(json);
  const remark = copied.ended ? 'Trading has already ended there, so it cannot be added.' : copied.missing.length ? `Testnet does not have ${copied.missing.map((name) => FIELD[name] ?? name).join(', ')}. Write it in the form.` : null;
  return { form: copied.form, remark, ended: copied.ended };
}

/** Fills the form below from the links of testnet markets. Nothing is added here: the owner checks and signs each market. */
export default function ImportMarkets({ base, onLoaded }: { base: string; onLoaded: (forms: Form[]) => void }) {
  const [pasted, setPasted] = useState('');
  const [working, setWorking] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad: boolean }[]>([]);
  const links = linksIn(pasted);
  const run = async () => {
    setWorking(true); setSaid([]);
    const forms: Form[] = []; const lines: { text: string; bad: boolean }[] = []; const failed: string[] = [];
    for (const link of links) {
      try {
        const { form, remark, ended } = await load(base, link);
        if (!ended) forms.push(form);
        lines.push({ text: `${form.question} ${remark ?? 'Ready to check.'}`, bad: remark !== null });
      } catch (error) { failed.push(link); lines.push({ text: `${link.slice(0, 120)}: ${error instanceof Error ? error.message : 'It could not be read.'}`, bad: true }); }
    }
    setWorking(false); setSaid(lines); setPasted(failed.join('\n'));
    if (forms.length) onLoaded(forms);
  };
  return <div className="space-y-2 rounded-lg border border-rule bg-sunken/60 p-3">
    <label className="block text-xs">Copy from testnet: paste the links of the markets, one on each line
      <textarea className="mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm text-ink outline-none focus:border-ink" rows={2} value={pasted} placeholder="https://theprobex.xyz/market/0x…" onChange={(e) => setPasted(e.target.value)} />
    </label>
    <p className={note}>The words and times go into the form. The result can be proposed from the close, disputed for 1 day, and the bond is 50 USDC, as mainnet needs it. Nothing is added until you check it and sign.</p>
    <button type="button" className={button('primary')} disabled={working || links.length === 0} onClick={() => void run()}>{working ? 'Reading testnet' : links.length > 1 ? `Load ${links.length} markets` : 'Load the market'}</button>
    {said.length ? <ul role="status" className="space-y-0.5 text-xs">{said.map(({ text, bad }) => <li key={text} className={`[overflow-wrap:anywhere] ${bad ? 'text-warning' : 'text-ink'}`}>{text}</li>)}</ul> : null}
  </div>;
}

export function Waiting({ count, onSkip }: { count: number; onSkip: () => void }) {
  if (count === 0) return null;
  return <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-ink">{count === 1 ? '1 more market comes into the form after this one.' : `${count} more markets come into the form after this one.`}
    <button type="button" className={button('plain')} onClick={onSkip}>Skip this one</button></p>;
}
