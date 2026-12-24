import type { NeonQueryFunction } from '@neondatabase/serverless';
import { getAccountsSql } from '@/lib/accounts-db';

/**
 * Admin console state in the shared accounts database (db/migrations/accounts/001_admin_console.sql): the owner's
 * passkeys (public keys only), one-time challenges, sessions and the sign-in log. One copy for both networks, so the
 * same passkeys and sessions work on testnet and mainnet. The per-network action log is in audit-log.ts.
 */
export type AdminPasskey = {
  id: string;
  publicKey: Uint8Array<ArrayBuffer>;
  counter: number;
  transports: string[];
  label: string;
};

export type ChallengePurpose = 'register' | 'login' | 'action';

export type AdminChallenge = {
  challenge: string;
  purpose: ChallengePurpose;
  sessionHash: string | null;
  actionDigest: string | null;
  expiresAt: Date;
};

export type AdminSession = {
  tokenHash: string;
  passkeyId: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
};

export type AuthEventKind =
  | 'register_ok'
  | 'register_failed'
  | 'login_ok'
  | 'login_failed'
  | 'setup_code_failed'
  | 'action_confirmed'
  | 'action_failed'
  | 'logout'
  | 'logout_all';

export const FAILURE_KINDS: AuthEventKind[] = ['register_failed', 'login_failed', 'setup_code_failed', 'action_failed'];

export type AuthEvent = { at: Date; kind: AuthEventKind; ipHash: string; passkeyId: string | null; detail: string | null };

export interface AdminStore {
  listPasskeys(): Promise<AdminPasskey[]>;
  /** Inserts only while fewer than `cap` passkeys exist, atomically. False when the cap is reached. */
  insertPasskeyCapped(passkey: AdminPasskey, cap: number, now: Date): Promise<boolean>;
  updateCounter(id: string, counter: number): Promise<void>;
  saveChallenge(challenge: AdminChallenge): Promise<void>;
  /** Removes and returns the challenge if it exists, has this purpose and has not expired. Single use. */
  takeChallenge(challenge: string, purpose: ChallengePurpose, now: Date): Promise<AdminChallenge | null>;
  createSession(session: AdminSession): Promise<void>;
  /** Returns the session and marks it used, unless idle past `idleMs` or past its absolute expiry. */
  touchSession(tokenHash: string, now: Date, idleMs: number): Promise<AdminSession | null>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteAllSessions(): Promise<void>;
  recordEvent(event: AuthEvent): Promise<void>;
  countFailures(ipHash: string, since: Date): Promise<number>;
  recentEvents(limit: number): Promise<AuthEvent[]>;
}

type Sql = NeonQueryFunction<false, false>;
type Row = Record<string, unknown>;

const toDate = (value: unknown) => (value instanceof Date ? value : new Date(String(value)));

function rowToSession(row: Row): AdminSession {
  return {
    tokenHash: String(row.token_hash),
    passkeyId: String(row.passkey_id),
    createdAt: toDate(row.created_at),
    lastSeenAt: toDate(row.last_seen_at),
    expiresAt: toDate(row.expires_at),
  };
}

export function sqlAdminStore(sql: Sql = getAccountsSql()): AdminStore {
  return {
    async listPasskeys() {
      const rows = (await sql`select id, public_key, counter, transports, label from admin_passkeys order by created_at`) as Row[];
      return rows.map((row) => ({
        id: String(row.id),
        publicKey: new Uint8Array(Buffer.from(String(row.public_key), 'base64')),
        counter: Number(row.counter),
        transports: Array.isArray(row.transports) ? row.transports.map(String) : [],
        label: String(row.label),
      }));
    },
    async insertPasskeyCapped(passkey, cap, now) {
      // The advisory lock serialises registrations, so two at once cannot both pass the count check.
      const results = await sql.transaction([
        sql`select pg_advisory_xact_lock(hashtext('admin_passkeys'))`,
        sql`insert into admin_passkeys (id, public_key, counter, transports, label, created_at)
            select ${passkey.id}, ${Buffer.from(passkey.publicKey).toString('base64')}, ${passkey.counter},
                   ${passkey.transports}, ${passkey.label}, ${now.toISOString()}
            where (select count(*) from admin_passkeys) < ${cap}
            returning id`,
      ]);
      return (results[1] as Row[]).length === 1;
    },
    async updateCounter(id, counter) {
      await sql`update admin_passkeys set counter = ${counter}, last_used_at = now() where id = ${id}`;
    },
    async saveChallenge(c) {
      await sql`insert into admin_challenges (challenge, purpose, session_hash, action_digest, expires_at)
                values (${c.challenge}, ${c.purpose}, ${c.sessionHash}, ${c.actionDigest}, ${c.expiresAt.toISOString()})`;
    },
    async takeChallenge(challenge, purpose, now) {
      const rows = (await sql`delete from admin_challenges
        where challenge = ${challenge} and purpose = ${purpose} and expires_at > ${now.toISOString()}
        returning challenge, purpose, session_hash, action_digest, expires_at`) as Row[];
      const row = rows[0];
      if (!row) return null;
      return {
        challenge: String(row.challenge),
        purpose: row.purpose as ChallengePurpose,
        sessionHash: row.session_hash == null ? null : String(row.session_hash),
        actionDigest: row.action_digest == null ? null : String(row.action_digest),
        expiresAt: toDate(row.expires_at),
      };
    },
    async createSession(s) {
      await sql`insert into admin_sessions (token_hash, passkey_id, created_at, last_seen_at, expires_at)
                values (${s.tokenHash}, ${s.passkeyId}, ${s.createdAt.toISOString()}, ${s.lastSeenAt.toISOString()}, ${s.expiresAt.toISOString()})`;
    },
    async touchSession(tokenHash, now, idleMs) {
      const idleCutoff = new Date(now.getTime() - idleMs).toISOString();
      const rows = (await sql`update admin_sessions set last_seen_at = ${now.toISOString()}
        where token_hash = ${tokenHash} and last_seen_at > ${idleCutoff} and expires_at > ${now.toISOString()}
        returning token_hash, passkey_id, created_at, last_seen_at, expires_at`) as Row[];
      return rows[0] ? rowToSession(rows[0]) : null;
    },
    async deleteSession(tokenHash) {
      await sql`delete from admin_sessions where token_hash = ${tokenHash}`;
    },
    async deleteAllSessions() {
      await sql`delete from admin_sessions`;
    },
    async recordEvent(e) {
      await sql`insert into admin_auth_events (at, kind, ip_hash, passkey_id, detail)
                values (${e.at.toISOString()}, ${e.kind}, ${e.ipHash}, ${e.passkeyId}, ${e.detail})`;
    },
    async countFailures(ipHash, since) {
      const rows = (await sql`select count(*)::int as n from admin_auth_events
        where ip_hash = ${ipHash} and at > ${since.toISOString()} and kind = any(${FAILURE_KINDS})`) as Row[];
      return Number(rows[0]?.n ?? 0);
    },
    async recentEvents(limit) {
      const rows = (await sql`select at, kind, ip_hash, passkey_id, detail from admin_auth_events
        order by at desc limit ${limit}`) as Row[];
      return rows.map((row) => ({
        at: toDate(row.at),
        kind: row.kind as AuthEventKind,
        ipHash: String(row.ip_hash),
        passkeyId: row.passkey_id == null ? null : String(row.passkey_id),
        detail: row.detail == null ? null : String(row.detail),
      }));
    },
  };
}
