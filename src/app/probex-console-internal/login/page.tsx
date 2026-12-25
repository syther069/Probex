import { notFound } from 'next/navigation';
import { consoleConfig } from '@/lib/admin/config';
import { returnPath } from '@/lib/admin/return-path';
import { LoginForm } from '../ConsoleForms';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Passkey sign-in. A console page without a session leads here, and the sign-in leads back to it. */
export default async function ConsoleLogin({ searchParams }: Props) {
  const config = consoleConfig();
  if (!config) notFound();
  const { next, expired } = await searchParams;
  const base = `/${config.slug}`;
  return <>
    <h1 className="text-3xl font-semibold">Sign in</h1>
    {expired === '1' ? <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning">
      You were signed out after 30 minutes without use. Sign in again to go on where you were.
    </p> : null}
    <p className="text-sm text-ink-2">Use one of the owner passkeys registered for this console.</p>
    <LoginForm base={base} to={`${base}${returnPath(next)}`} />
  </>;
}
