import { requireAdminSession } from '@/lib/admin/guard';
import { buildNetwork } from '@/lib/network-selection';
import { getNetwork } from '@/lib/networks';
import { SessionControls } from './ConsoleForms';

const KIND_LABEL: Record<string, string> = {
  register_ok: 'Passkey registered',
  register_failed: 'Registration failed',
  login_ok: 'Signed in',
  login_failed: 'Sign-in failed',
  setup_code_failed: 'Wrong setup code',
  action_confirmed: 'Action confirmed',
  action_failed: 'Action check failed',
  logout: 'Signed out',
  logout_all: 'Signed out everywhere',
};

/** Console home. Without a valid session this is the site's normal 404 (requireAdminSession). */
export default async function ConsoleHome() {
  const { session, config, store } = await requireAdminSession();
  const [passkeys, events] = await Promise.all([store.listPasskeys(), store.recentEvents(20)]);
  const network = getNetwork(buildNetwork());
  const base = `/${config.slug}`;
  return <>
    <header className="space-y-2">
      <p className="text-xs uppercase tracking-wider">Owner console</p>
      <h1 className="text-3xl font-semibold">Probex console</h1>
      <p className="text-sm text-ink-2">
        This deployment runs {network.name}. Signed in with {passkeys.find((p) => p.id === session.passkeyId)?.label ?? 'a passkey'} until{' '}
        {session.expiresAt.toISOString().slice(11, 16)} UTC at the latest, or 30 minutes without use.
      </p>
    </header>
    <section className="space-y-2 rounded-2xl border border-rule bg-panel p-4">
      <h2 className="font-semibold">Passkeys</h2>
      <ul className="text-sm text-ink-2">
        {passkeys.map((p) => <li key={p.id}>{p.label}</li>)}
      </ul>
    </section>
    <section className="space-y-2 rounded-2xl border border-rule bg-panel p-4">
      <h2 className="font-semibold">Recent sign-in activity</h2>
      <table className="w-full text-left text-sm">
        <thead className="text-ink-2"><tr><th className="py-1">Time (UTC)</th><th>Event</th><th>Detail</th></tr></thead>
        <tbody>
          {events.map((e, i) => <tr key={i} className="border-t border-rule">
            <td className="py-1">{e.at.toISOString().slice(0, 16).replace('T', ' ')}</td>
            <td>{KIND_LABEL[e.kind] ?? e.kind}</td>
            <td className="text-ink-2">{e.detail ?? ''}</td>
          </tr>)}
        </tbody>
      </table>
    </section>
    <SessionControls base={base} />
  </>;
}
