import { notFound } from 'next/navigation';
import { consoleConfig } from '@/lib/admin/config';
import { sqlAdminStore } from '@/lib/admin/store';
import { MAX_PASSKEYS, registrationOpen } from '@/lib/admin/webauthn';
import { SetupForm } from '../ConsoleForms';

/** One-time passkey registration. A 404 unless ADMIN_SETUP_CODE is set and fewer than two passkeys exist. */
export default async function ConsoleSetup() {
  const config = consoleConfig();
  if (!config) notFound();
  const store = sqlAdminStore();
  if (!(await registrationOpen({ store }))) notFound();
  const count = (await store.listPasskeys()).length;
  return <>
    <h1 className="text-3xl font-semibold">Register owner passkeys</h1>
    <p className="text-sm text-ink-2">
      {count} of {MAX_PASSKEYS} registered. Register two devices, for example a phone and a laptop or a hardware key,
      then remove ADMIN_SETUP_CODE from the environment.
    </p>
    <SetupForm base={`/${config.slug}`} />
  </>;
}
