'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { buttonClasses } from '@/components/ui/Button';
import { consolePost, createPasskey, signWithPasskey } from '@/lib/admin/webauthn-browser';

const input = 'w-full rounded-xl border border-rule bg-sunken px-3 py-2 text-sm outline-none focus:border-ink';
const button = buttonClasses('secondary', 'md');

function Message({ text }: { text: string }) {
  return text ? <p role="status" className="text-sm text-ink-2">{text}</p> : null;
}

/** `to`: the console page to open after the sign-in. The server has checked it (return-path.ts). */
export function LoginForm({ base, to }: { base: string; to: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function signIn() {
    setBusy(true);
    setMessage('');
    try {
      const options = await consolePost<Parameters<typeof signWithPasskey>[0]>(`${base}/auth/login-options`, {});
      const response = await signWithPasskey(options);
      await consolePost(`${base}/auth/login`, { response });
      router.replace(to);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }
  return <div className="space-y-3">
    <button type="button" className={button} disabled={busy} onClick={signIn}>{busy ? 'Waiting for passkey' : 'Sign in with passkey'}</button>
    <Message text={message} />
  </div>;
}

export function SetupForm({ base }: { base: string }) {
  const [setupCode, setSetupCode] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function register() {
    setBusy(true);
    setMessage('');
    try {
      const options = await consolePost<Parameters<typeof createPasskey>[0]>(`${base}/auth/register-options`, { setupCode });
      const response = await createPasskey(options);
      await consolePost(`${base}/auth/register`, { setupCode, label, response });
      setMessage('Passkey registered.');
      window.location.reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Registration failed');
    } finally {
      setBusy(false);
    }
  }
  return <div className="space-y-3">
    <label className="block space-y-1 text-sm">
      <span>Setup code</span>
      <input className={input} type="password" autoComplete="off" value={setupCode} onChange={(e) => setSetupCode(e.target.value)} />
    </label>
    <label className="block space-y-1 text-sm">
      <span>Device name</span>
      <input className={input} maxLength={60} placeholder="Laptop" value={label} onChange={(e) => setLabel(e.target.value)} />
    </label>
    <button type="button" className={button} disabled={busy || !setupCode} onClick={register}>{busy ? 'Waiting for passkey' : 'Register this device'}</button>
    <Message text={message} />
  </div>;
}

export function SessionControls({ base }: { base: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function end(step: 'logout' | 'logout-all') {
    setBusy(true);
    try {
      await consolePost(`${base}/auth/${step}`, {});
    } finally {
      router.replace(`${base}/login`);
      router.refresh();
    }
  }
  return <div className="flex gap-3">
    <button type="button" className={button} disabled={busy} onClick={() => end('logout')}>Sign out</button>
    <button type="button" className={button} disabled={busy} onClick={() => end('logout-all')}>Sign out everywhere</button>
  </div>;
}
