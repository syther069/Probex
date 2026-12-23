import { describe, expect, it } from 'vitest';
import type { ConsoleConfig } from '@/lib/admin/config';
import { readSession, SESSION_IDLE_MS, SESSION_MAX_MS } from '@/lib/admin/session';
import {
  beginActionConfirmation,
  beginLogin,
  beginRegistration,
  ConsoleRefused,
  finishLogin,
  finishRegistration,
  LOCK_FAILURES,
  LOCK_WINDOW_MS,
  MAX_PASSKEYS,
  registrationOpen,
  requireFreshPasskey,
  type ConsoleAction,
  type ConsoleContext,
} from '@/lib/admin/webauthn';
import { memoryAdminStore, softwarePasskey } from './helpers/admin-console';

// Real WebAuthn checks: @simplewebauthn/server verifies real P-256 signatures from a software passkey. Nothing mocked.
const CONFIG: ConsoleConfig = { slug: 'console-path-for-tests', rpID: 'probex.test', rpName: 'Probex console', origin: 'https://probex.test' };
const SETUP_CODE = 'setup-code-for-tests-0123456789';
const ENV = { ADMIN_SETUP_CODE: SETUP_CODE };
const T0 = new Date('2026-12-21T10:00:00Z');

function setup() {
  const mem = memoryAdminStore();
  const ctx = (overrides: Partial<ConsoleContext> = {}): ConsoleContext => ({
    store: mem.store, config: CONFIG, ip: '203.0.113.7', now: T0, env: ENV, ...overrides,
  });
  return { mem, ctx };
}

async function register(ctx: ConsoleContext) {
  const key = softwarePasskey(CONFIG.rpID, CONFIG.origin);
  const options = await beginRegistration(ctx, SETUP_CODE);
  await finishRegistration(ctx, SETUP_CODE, key.register(options.challenge), 'Laptop');
  return key;
}

async function login(ctx: ConsoleContext, key: ReturnType<typeof softwarePasskey>) {
  const options = await beginLogin(ctx);
  return finishLogin(ctx, key.assert(options.challenge));
}

async function refusal(promise: Promise<unknown>): Promise<ConsoleRefused> {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(ConsoleRefused);
  return error as ConsoleRefused;
}

const PUBLISH: ConsoleAction = { network: 'mainnet', kind: 'publish', payload: { draftId: 'd1', termsHash: '0xabc', seedUsdc: '50' } };

describe('registration', () => {
  it('registers a passkey and keeps only its public key', async () => {
    const { mem, ctx } = setup();
    const key = await register(ctx());
    expect(mem.passkeys).toHaveLength(1);
    expect(mem.passkeys[0].id).toBe(key.id);
    expect(mem.passkeys[0].publicKey.length).toBeGreaterThan(60);
    expect(mem.events.map((e) => e.kind)).toEqual(['register_ok']);
  });

  it('closes after two passkeys (RF5)', async () => {
    const { mem, ctx } = setup();
    await register(ctx());
    await register(ctx());
    expect(mem.passkeys).toHaveLength(MAX_PASSKEYS);
    expect(await registrationOpen(ctx())).toBe(false);
    const third = await refusal(beginRegistration(ctx(), SETUP_CODE));
    expect(third.status).toBe(404);
  });

  it('refuses when the cap is reached between options and verify', async () => {
    const { mem, ctx } = setup();
    const late = softwarePasskey(CONFIG.rpID, CONFIG.origin);
    const options = await beginRegistration(ctx(), SETUP_CODE);
    await register(ctx());
    // A passkey slipped in another way: the atomic insert, not the earlier count, decides.
    await mem.store.insertPasskeyCapped({ id: 'other', publicKey: new Uint8Array(77), counter: 0, transports: [], label: 'x' }, 9, T0);
    const error = await refusal(finishRegistration(ctx(), SETUP_CODE, late.register(options.challenge), 'Phone'));
    expect(error.status).toBe(404);
    expect(mem.passkeys.map((p) => p.id)).not.toContain(late.id);
  });

  it('lets only one of two registrations racing for the last slot in', async () => {
    const { mem, ctx } = setup();
    await register(ctx());
    const a = softwarePasskey(CONFIG.rpID, CONFIG.origin);
    const b = softwarePasskey(CONFIG.rpID, CONFIG.origin);
    const optionsA = await beginRegistration(ctx(), SETUP_CODE);
    const optionsB = await beginRegistration(ctx(), SETUP_CODE);
    const results = await Promise.allSettled([
      finishRegistration(ctx(), SETUP_CODE, a.register(optionsA.challenge), 'A'),
      finishRegistration(ctx(), SETUP_CODE, b.register(optionsB.challenge), 'B'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(mem.passkeys).toHaveLength(MAX_PASSKEYS);
  });

  it('is closed without a setup code in the environment, or with a short one', async () => {
    const { ctx } = setup();
    expect((await refusal(beginRegistration(ctx({ env: {} }), SETUP_CODE))).status).toBe(404);
    expect((await refusal(beginRegistration(ctx({ env: { ADMIN_SETUP_CODE: 'short' } }), 'short'))).status).toBe(404);
  });

  it('refuses a wrong setup code and logs it as a failure', async () => {
    const { mem, ctx } = setup();
    expect((await refusal(beginRegistration(ctx(), 'wrong-code-wrong-code-wrong'))).status).toBe(400);
    expect(mem.events.map((e) => e.kind)).toEqual(['setup_code_failed']);
    expect(mem.challenges.size).toBe(0);
  });

  it('refuses a response made for another origin', async () => {
    const { mem, ctx } = setup();
    const key = softwarePasskey(CONFIG.rpID, CONFIG.origin);
    const options = await beginRegistration(ctx(), SETUP_CODE);
    await refusal(finishRegistration(ctx(), SETUP_CODE, key.register(options.challenge, { origin: 'https://evil.test' }), 'x'));
    expect(mem.passkeys).toHaveLength(0);
  });
});

describe('sign-in', () => {
  it('signs in with a registered passkey and starts a session', async () => {
    const { mem, ctx } = setup();
    const key = await register(ctx());
    const { token, session } = await login(ctx(), key);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mem.sessions.has(token)).toBe(false); // only the hash is stored
    expect(session.passkeyId).toBe(key.id);
    expect(await readSession(mem.store, token, T0)).not.toBeNull();
  });

  it('refuses an unregistered passkey', async () => {
    const { mem, ctx } = setup();
    await register(ctx());
    const stranger = softwarePasskey(CONFIG.rpID, CONFIG.origin);
    const options = await beginLogin(ctx());
    await refusal(finishLogin(ctx(), stranger.assert(options.challenge)));
    expect(mem.sessions.size).toBe(0);
  });

  it('refuses a wrong origin', async () => {
    const { mem, ctx } = setup();
    const key = await register(ctx());
    const options = await beginLogin(ctx());
    await refusal(finishLogin(ctx(), key.assert(options.challenge, { origin: 'https://probex.test.evil.test' })));
    expect(mem.sessions.size).toBe(0);
  });

  it('refuses without user verification', async () => {
    const { ctx } = setup();
    const key = await register(ctx());
    const options = await beginLogin(ctx());
    await refusal(finishLogin(ctx(), key.assert(options.challenge, { userVerified: false })));
  });

  it('refuses a replayed challenge', async () => {
    const { mem, ctx } = setup();
    const key = await register(ctx());
    const options = await beginLogin(ctx());
    const response = key.assert(options.challenge);
    await finishLogin(ctx(), response);
    await refusal(finishLogin(ctx(), response));
    expect(mem.sessions.size).toBe(1);
  });

  it('refuses an expired challenge', async () => {
    const { ctx } = setup();
    const key = await register(ctx());
    const options = await beginLogin(ctx());
    await refusal(finishLogin(ctx({ now: new Date(T0.getTime() + 6 * 60_000) }), key.assert(options.challenge)));
  });

  it('refuses a challenge we never issued', async () => {
    const { ctx } = setup();
    const key = await register(ctx());
    await refusal(finishLogin(ctx(), key.assert('bm90LWlzc3VlZC1ieS11cw')));
  });

  it('locks an address after 5 failures in 15 minutes, then lets it try again (RF5)', async () => {
    const { ctx } = setup();
    const key = await register(ctx());
    for (let i = 0; i < LOCK_FAILURES; i += 1) await refusal(finishLogin(ctx(), key.assert('bm90LWlzc3VlZC1ieS11cw')));
    expect((await refusal(beginLogin(ctx()))).status).toBe(429);
    // Even a valid passkey is refused while locked.
    const options = await beginLogin(ctx({ ip: '198.51.100.1' }));
    expect((await refusal(finishLogin(ctx(), key.assert(options.challenge)))).status).toBe(429);
    // Another address is not locked out by these failures.
    await login(ctx({ ip: '198.51.100.1' }), key);
    // After the window the address can sign in again.
    await login(ctx({ now: new Date(T0.getTime() + LOCK_WINDOW_MS + 1000) }), key);
  });
});

describe('sessions (RF5)', () => {
  it('ends after 30 minutes without use', async () => {
    const { mem, ctx } = setup();
    const { token } = await login(ctx(), await register(ctx()));
    expect(await readSession(mem.store, token, new Date(T0.getTime() + SESSION_IDLE_MS - 1000))).not.toBeNull();
    const later = new Date(T0.getTime() + 2 * SESSION_IDLE_MS);
    expect(await readSession(mem.store, token, later)).toBeNull();
  });

  it('ends after 8 hours even when used', async () => {
    const { mem, ctx } = setup();
    const { token } = await login(ctx(), await register(ctx()));
    for (let t = 20 * 60_000; t < SESSION_MAX_MS; t += 20 * 60_000) {
      expect(await readSession(mem.store, token, new Date(T0.getTime() + t))).not.toBeNull();
    }
    expect(await readSession(mem.store, token, new Date(T0.getTime() + SESSION_MAX_MS))).toBeNull();
  });

  it('rejects missing and unknown tokens', async () => {
    const { mem } = setup();
    expect(await readSession(mem.store, undefined, T0)).toBeNull();
    expect(await readSession(mem.store, 'not-a-session', T0)).toBeNull();
  });
});

describe('fresh passkey for actions (RF5)', () => {
  async function signedIn() {
    const { mem, ctx } = setup();
    const key = await register(ctx());
    const { session } = await login(ctx(), key);
    return { mem, ctx, key, session };
  }

  it('accepts a check made for this exact action and session', async () => {
    const { mem, ctx, key, session } = await signedIn();
    const options = await beginActionConfirmation(ctx(), session, PUBLISH);
    await requireFreshPasskey(ctx(), session, PUBLISH, key.assert(options.challenge));
    expect(mem.events.at(-1)?.kind).toBe('action_confirmed');
  });

  it('refuses an action without a passkey check', async () => {
    const { ctx, session } = await signedIn();
    expect((await refusal(requireFreshPasskey(ctx(), session, PUBLISH, null))).status).toBe(400);
  });

  it('refuses a check made for a different action', async () => {
    const { ctx, key, session } = await signedIn();
    const options = await beginActionConfirmation(ctx(), session, PUBLISH);
    const other = { ...PUBLISH, payload: { ...(PUBLISH.payload as object), seedUsdc: '5000' } };
    await refusal(requireFreshPasskey(ctx(), session, other, key.assert(options.challenge)));
  });

  it('refuses a check made for the other network', async () => {
    const { ctx, key, session } = await signedIn();
    const options = await beginActionConfirmation(ctx(), session, { ...PUBLISH, network: 'testnet' });
    await refusal(requireFreshPasskey(ctx(), session, PUBLISH, key.assert(options.challenge)));
  });

  it('refuses a check asked for by another session', async () => {
    const { ctx, key, session } = await signedIn();
    const { session: other } = await login(ctx(), key);
    const options = await beginActionConfirmation(ctx(), other, PUBLISH);
    await refusal(requireFreshPasskey(ctx(), session, PUBLISH, key.assert(options.challenge)));
  });

  it('refuses a login challenge used as an action check', async () => {
    const { ctx, key, session } = await signedIn();
    const options = await beginLogin(ctx());
    await refusal(requireFreshPasskey(ctx(), session, PUBLISH, key.assert(options.challenge)));
  });

  it('uses each check once', async () => {
    const { ctx, key, session } = await signedIn();
    const options = await beginActionConfirmation(ctx(), session, PUBLISH);
    const response = key.assert(options.challenge);
    await requireFreshPasskey(ctx(), session, PUBLISH, response);
    await refusal(requireFreshPasskey(ctx(), session, PUBLISH, response));
  });

  it('gives the same digest for the same action written in another key order', async () => {
    const { ctx, key, session } = await signedIn();
    const options = await beginActionConfirmation(ctx(), session, PUBLISH);
    const reordered: ConsoleAction = { kind: 'publish', payload: { seedUsdc: '50', termsHash: '0xabc', draftId: 'd1' }, network: 'mainnet' };
    await requireFreshPasskey(ctx(), session, reordered, key.assert(options.challenge));
  });
});
