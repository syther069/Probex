import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import type { AdminChallenge, AdminPasskey, AdminSession, AdminStore, AuthEvent } from '@/lib/admin/store';
import { FAILURE_KINDS } from '@/lib/admin/store';

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest();
const b64u = (data: Buffer) => data.toString('base64url');

/**
 * A software passkey with a real P-256 key, so the tests run the library's actual signature checks.
 * Builds WebAuthn attestation (fmt "none") and assertion responses by hand.
 */
export function softwarePasskey(rpID: string, origin: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const x = Buffer.from(jwk.x!, 'base64url');
  const y = Buffer.from(jwk.y!, 'base64url');
  const credentialId = randomBytes(16);
  const id = b64u(credentialId);
  // COSE EC2 key: {1: 2, 3: -7, -1: 1, -2: x, -3: y}
  const cose = Buffer.concat([Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]), x, Buffer.from([0x22, 0x58, 0x20]), y]);
  let counter = 0;

  function authData(flags: number, extra: Buffer = Buffer.alloc(0), rp = rpID) {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    return Buffer.concat([sha256(rp), Buffer.from([flags]), count, extra]);
  }

  return {
    id,
    register(challenge: string, opts: { origin?: string } = {}) {
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: opts.origin ?? origin, crossOrigin: false }));
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(credentialId.length);
      const data = authData(0x45, Buffer.concat([Buffer.alloc(16), idLength, credentialId, cose]));
      const dataLength = Buffer.alloc(2);
      dataLength.writeUInt16BE(data.length);
      // CBOR {"fmt": "none", "attStmt": {}, "authData": bytes}
      const attestation = Buffer.concat([
        Buffer.from([0xa3, 0x63]), Buffer.from('fmt'), Buffer.from([0x64]), Buffer.from('none'),
        Buffer.from([0x67]), Buffer.from('attStmt'), Buffer.from([0xa0]),
        Buffer.from([0x68]), Buffer.from('authData'), Buffer.from([0x59]), dataLength, data,
      ]);
      return {
        id, rawId: id, type: 'public-key' as const,
        response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attestation), transports: ['internal' as const] },
        clientExtensionResults: {},
      };
    },
    assert(challenge: string, opts: { origin?: string; userVerified?: boolean } = {}) {
      counter += 1;
      const data = authData(opts.userVerified === false ? 0x01 : 0x05);
      const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: opts.origin ?? origin, crossOrigin: false }));
      const signature = sign('sha256', Buffer.concat([data, sha256(clientData)]), privateKey);
      return {
        id, rawId: id, type: 'public-key' as const,
        response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(data), signature: b64u(signature) },
        clientExtensionResults: {},
      };
    },
  };
}

/** In-memory AdminStore with the same rules as the SQL one. */
export function memoryAdminStore() {
  const passkeys: AdminPasskey[] = [];
  const challenges = new Map<string, AdminChallenge>();
  const sessions = new Map<string, AdminSession>();
  const events: AuthEvent[] = [];
  const store: AdminStore = {
    async listPasskeys() { return passkeys.map((p) => ({ ...p })); },
    async insertPasskeyCapped(passkey, cap) {
      if (passkeys.length >= cap) return false;
      passkeys.push({ ...passkey });
      return true;
    },
    async updateCounter(id, counter) {
      const p = passkeys.find((k) => k.id === id);
      if (p) p.counter = counter;
    },
    async saveChallenge(c) { challenges.set(c.challenge, { ...c }); },
    async takeChallenge(challenge, purpose, now) {
      const c = challenges.get(challenge);
      if (!c || c.purpose !== purpose || c.expiresAt <= now) return null;
      challenges.delete(challenge);
      return c;
    },
    async createSession(s) { sessions.set(s.tokenHash, { ...s }); },
    async touchSession(tokenHash, now, idleMs) {
      const s = sessions.get(tokenHash);
      if (!s || s.lastSeenAt.getTime() <= now.getTime() - idleMs || s.expiresAt <= now) return null;
      s.lastSeenAt = now;
      return { ...s };
    },
    async deleteSession(tokenHash) { sessions.delete(tokenHash); },
    async deleteAllSessions() { sessions.clear(); },
    async recordEvent(e) { events.push(e); },
    async countFailures(ipHash, since) {
      return events.filter((e) => e.ipHash === ipHash && e.at > since && FAILURE_KINDS.includes(e.kind)).length;
    },
    async recentEvents(limit) { return [...events].reverse().slice(0, limit); },
  };
  return { store, passkeys, challenges, sessions, events };
}
