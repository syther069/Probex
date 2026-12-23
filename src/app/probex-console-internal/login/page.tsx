import { notFound } from 'next/navigation';
import { consoleConfig } from '@/lib/admin/config';
import { LoginForm } from '../ConsoleForms';

export default function ConsoleLogin() {
  const config = consoleConfig();
  if (!config) notFound();
  return <>
    <h1 className="text-3xl font-semibold">Sign in</h1>
    <p className="text-sm text-ink-2">Use one of the owner passkeys registered for this console.</p>
    <LoginForm base={`/${config.slug}`} />
  </>;
}
