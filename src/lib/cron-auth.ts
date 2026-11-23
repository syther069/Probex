import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';

type CronAuthorization =
  | { ok: true; secret: string }
  | { ok: false; response: NextResponse };

/**
 * Bearer-secret check for cron routes.
 *
 * Read-only routes use CRON_SECRET. Routes that can sign a transaction or move funds pass `{ signing: true }` and
 * use CRON_SIGNING_SECRET instead (rebuild plan Phase 1 task 7). Each kind refuses the other's secret, and a
 * signing route refuses to run at all when CRON_SIGNING_SECRET is missing or equal to CRON_SECRET, so a leaked
 * read-only secret can never trigger a transaction.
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

  return { ok: true, secret };
}
