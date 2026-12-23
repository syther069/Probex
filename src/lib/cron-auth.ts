import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { buildNetwork, parseNetwork } from './network-selection';
import { getNetwork, type NetworkId } from './networks';
import { getSigner, SignerRefused, type SignerRole } from './signer';

type CronAuthorization =
  | { ok: true; secret: string; network: NetworkId }
  | { ok: false; response: NextResponse };

/**
 * Bearer-secret check for cron routes.
 *
 * Read-only routes use CRON_SECRET. Routes that can sign a transaction or move funds pass `{ signing: true }` and
 * use CRON_SIGNING_SECRET instead (rebuild plan Phase 1 task 7). Each kind refuses the other's secret, and a
 * signing route refuses to run at all when CRON_SIGNING_SECRET is missing or equal to CRON_SECRET, so a leaked
 * read-only secret can never trigger a transaction.
 *
 * Mainnet plan PR 6: after the secret, every cron request must name its network with `?network=testnet|mainnet`
 * (400 otherwise). A deployment runs jobs only for its build network (409 for the other one), because the routes still
 * read build-network config. Signing jobs refuse while that network is in prelaunch (503), so nothing is signed on
 * mainnet before launch.
 */
export function authorizeCronRequest(request: Request, options: { signing?: boolean } = {}): CronAuthorization {
  const readOnly = process.env.CRON_SECRET?.trim();
  const signingSecret = process.env.CRON_SIGNING_SECRET?.trim();
  const secret = options.signing ? signingSecret : readOnly;
  const name = options.signing ? 'CRON_SIGNING_SECRET' : 'CRON_SECRET';

  if (!secret || (options.signing && secret === readOnly)) {
    console.error(`${name} is not configured${options.signing && secret ? ' separately from CRON_SECRET' : ''}; rejecting cron request.`);
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Cron service is not configured' },
        { status: 503 },
      ),
    };
  }

  const supplied = Buffer.from(request.headers.get('authorization') ?? '', 'utf8');
  const expected = Buffer.from(`Bearer ${secret}`, 'utf8');
  const authorized =
    supplied.length === expected.length &&
    timingSafeEqual(supplied, expected);

  if (!authorized) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    };
  }

  const network = parseNetwork(new URL(request.url).searchParams.get('network'));
  if (!network) return refuse(400, 'network is required: ?network=testnet or ?network=mainnet');
  if (network !== buildNetwork()) return refuse(409, `This deployment runs jobs for ${buildNetwork()} only`);
  const config = getNetwork(network);
  if (options.signing && config.status === 'prelaunch') {
    return refuse(503, `${config.name} is in prelaunch; signing jobs are off`);
  }

  return { ok: true, secret, network };
}

function refuse(status: number, error: string): CronAuthorization {
  return { ok: false, response: NextResponse.json({ error }, { status }) };
}

/**
 * A signing account for a cron route (mainnet plan PR 6): getSigner's refusals become a 503 with the reason, which
 * never contains a key. Any other error is not caught here.
 */
export async function cronSigner(
  network: NetworkId,
  role: SignerRole,
  client: { getChainId(): Promise<number> },
): Promise<{ ok: true; account: Awaited<ReturnType<typeof getSigner>> } | { ok: false; response: NextResponse }> {
  try {
    return { ok: true, account: await getSigner(network, role, client) };
  } catch (error) {
    if (error instanceof SignerRefused) return { ok: false, response: NextResponse.json({ error: error.message }, { status: 503 }) };
    throw error;
  }
}
