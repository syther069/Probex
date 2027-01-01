'use client';

import React, { useState } from 'react';
import { useAccount } from 'wagmi';
import { useNetwork } from '@/components/network/NetworkProvider';
import Button from '@/components/ui/Button';
import Card from '@/components/ui/Card';
import Input, { fieldClasses } from '@/components/ui/Input';
import { MESSAGE_KINDS } from '@/lib/exchange/desk';

const SAID: Record<string, string> = {
  message_too_short: 'Please write a little more, at least 10 characters.', message_too_long: 'This is too long. A message can have up to 4,000 characters.', bad_wallet: 'This is no wallet address.',
  too_many_requests: 'Too many messages were sent. Try again later, or write to us on X.',
};
const FAILED = 'Your message could not be sent right now. It is still here, so you can try again, or write to us on X.';

/** A message to the team. Only the owner's console shows it. */
export default function SupportForm() {
  const { network } = useNetwork();
  const { address } = useAccount();
  const [kind, setKind] = useState('problem'); const [message, setMessage] = useState(''); const [contact, setContact] = useState(''); const [link, setLink] = useState(''); const [website, setWebsite] = useState('');
  const [withWallet, setWithWallet] = useState(false);
  const [state, setState] = useState<'open' | 'sending' | 'sent'>('open'); const [problem, setProblem] = useState('');
  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    setState('sending'); setProblem('');
    const response = await fetch('/api/support', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, network, message, contact, link, website, wallet: withWallet && address ? address : '' }) }).catch(() => null);
    if (response?.ok) { setState('sent'); setMessage(''); setLink(''); return; }
    const json = await response?.json().catch(() => null) as { error?: string } | null;
    setState('open'); setProblem(SAID[json?.error ?? ''] ?? FAILED);
  };
  if (state === 'sent') return <Card className="mt-6"><p role="status" className="text-sm text-ink">Thank you, your message has arrived.{contact ? ' We answer there when we can.' : ' You left no contact, so we cannot answer it.'}</p>
    <Button variant="secondary" size="md" className="mt-3" onClick={() => setState('open')}>Write another message</Button></Card>;
  return <Card className="mt-6">
    <h2 className="text-base font-semibold text-ink">Write to us</h2>
    <p className="mt-1 text-sm text-ink-2">Report a problem or tell us what you think. Only our team reads it. Never send a seed phrase, a private key or a passkey code.</p>
    <form onSubmit={(e) => void send(e)} className="mt-4 space-y-4">
      <div className="space-y-1.5"><label htmlFor="support-kind" className="block text-[13px] font-medium text-ink-2">What is it about?</label>
        <select id="support-kind" className={fieldClasses} value={kind} onChange={(e) => setKind(e.target.value)}>{MESSAGE_KINDS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></div>
      <div className="space-y-1.5"><label htmlFor="support-message" className="block text-[13px] font-medium text-ink-2">Your message</label>
        <textarea id="support-message" required minLength={10} maxLength={4_000} rows={5} className={`${fieldClasses} h-auto py-2.5`} value={message} onChange={(e) => setMessage(e.target.value)} /></div>
      <Input label="Link of the market or page (optional)" maxLength={500} value={link} onChange={(e) => setLink(e.target.value)} autoComplete="off" />
      <Input label="Where can we answer? (optional)" hint="An email address or your name on X or Discord." maxLength={200} value={contact} onChange={(e) => setContact(e.target.value)} />
      <div aria-hidden className="hidden"><label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></label></div>
      {address ? <label className="flex items-start gap-2 text-sm text-ink-2"><input type="checkbox" className="mt-1" checked={withWallet} onChange={(e) => setWithWallet(e.target.checked)} />Send the address of my connected wallet too</label> : null}
      {problem ? <p role="alert" className="text-sm text-danger">{problem}</p> : null}
      <Button type="submit" size="md" disabled={state === 'sending'}>{state === 'sending' ? 'Sending' : 'Send'}</Button>
    </form>
  </Card>;
}
