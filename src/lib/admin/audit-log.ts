import { createHash } from 'node:crypto';
import { getSql } from '@/lib/db';
import type { NetworkId } from '@/lib/networks';
import { canonicalJson } from './webauthn';

/**
 * Append-only action log per network (mainnet plan 6.7): who, what, payload hash, transaction hash and time.
 * The table refuses updates and deletes (db/migrations/018_admin_audit.sql).
 */
export async function audit(
  network: NetworkId,
  actor: string,
  action: string,
  detail: unknown,
  txHash: string | null = null,
): Promise<void> {
  const payload = canonicalJson(detail);
  const payloadHash = createHash('sha256').update(payload).digest('hex');
  const sql = getSql(network);
  await sql`insert into admin_audit (actor, action, payload_hash, payload, tx_hash)
            values (${actor}, ${action}, ${payloadHash}, ${payload}::jsonb, ${txHash})`;
}
