import { createHash, timingSafeEqual } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { NetworkId } from '@/lib/networks';
import type { ConsoleConfig } from './config';
import { createSession } from './session';
import type { AdminSession, AdminStore, AuthEventKind } from './store';

/**
 * Owner passkeys for the admin console (mainnet plan 6.7, PR 7). The server keeps only public keys and checks every
 * signature itself. User verification (PIN or biometric) is required. Challenges are stored server side, used once
 * and expire after 5 minutes.
 *
 * - Registration needs ADMIN_SETUP_CODE and stops at MAX_PASSKEYS. Remove the code from the environment afterwards.
 * - Sign-in: any registered passkey, then a session (session.ts).
 * - Actions that sign on chain or move money need a fresh passkey check whose challenge is bound to that exact action
 *   (network, kind, payload) and to the session asking for it.
 * - Five failures from one address in 15 minutes lock that address out for the rest of the window.
 */
export const MAX_PASSKEYS = 2;
export const CHALLENGE_TTL_MS = 5 * 60_000;
export const LOCK_FAILURES = 5;
export const LOCK_WINDOW_MS = 15 * 60_000;
const MIN_SETUP_CODE = 24;

export class ConsoleRefused extends Error {
  constructor(
    readonly status: 400 | 404 | 429,
    message: string,
  ) {
    super(message);
    this.name = 'ConsoleRefused';
  }
}

export type ConsoleContext = {
  store: AdminStore;
  config: ConsoleConfig;
  ip: string;
  now: Date;
  env?: Record<string, string | undefined>;
};

export type ConsoleAction = { network: NetworkId; kind: string; payload: unknown };

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Stable JSON: object keys sorted, so the same action always gives the same digest. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  return JSON.stringify(value ?? null);
}

export function actionDigest(action: ConsoleAction): string {
  return sha256(canonicalJson({ network: action.network, kind: action.kind, payload: action.payload }));
}

export function hashIp(ip: string): string {
  return sha256(`probex-admin-ip:${ip}`);
}

async function record(ctx: ConsoleContext, kind: AuthEventKind, passkeyId: string | null, detail: string | null = null) {
  await ctx.store.recordEvent({ at: ctx.now, kind, ipHash: hashIp(ctx.ip), passkeyId, detail });
}

async function assertNotLocked(ctx: ConsoleContext) {
  const failures = await ctx.store.countFailures(hashIp(ctx.ip), new Date(ctx.now.getTime() - LOCK_WINDOW_MS));
  if (failures >= LOCK_FAILURES) throw new ConsoleRefused(429, 'Too many failed attempts. Try again later.');
}

async function fail(ctx: ConsoleContext, kind: AuthEventKind, passkeyId: string | null, detail: string): Promise<never> {
  await record(ctx, kind, passkeyId, detail);
  throw new ConsoleRefused(400, kind === 'action_failed' ? 'Passkey confirmation failed' : 'Passkey check failed');
}

function setupCodeMatches(ctx: ConsoleContext, given: string): boolean {
  const expected = (ctx.env ?? process.env).ADMIN_SETUP_CODE?.trim() ?? '';
  if (expected.length < MIN_SETUP_CODE) return false;
  const a = Buffer.from(sha256(given));
  const b = Buffer.from(sha256(expected));
  return timingSafeEqual(a, b);
}

/** True while passkeys can still be registered: a setup code is configured and the cap is not reached. */
export async function registrationOpen(ctx: Pick<ConsoleContext, 'store' | 'env'>): Promise<boolean> {
  const code = (ctx.env ?? process.env).ADMIN_SETUP_CODE?.trim() ?? '';
  if (code.length < MIN_SETUP_CODE) return false;
  return (await ctx.store.listPasskeys()).length < MAX_PASSKEYS;
}

async function checkSetup(ctx: ConsoleContext, setupCode: string) {
  await assertNotLocked(ctx);
  if (!(await registrationOpen(ctx))) throw new ConsoleRefused(404, 'Not found');
  if (!setupCodeMatches(ctx, setupCode)) await fail(ctx, 'setup_code_failed', null, 'wrong setup code');
}

export async function beginRegistration(ctx: ConsoleContext, setupCode: string): Promise<PublicKeyCredentialCreationOptionsJSON> {
  await checkSetup(ctx, setupCode);
  const existing = await ctx.store.listPasskeys();
  const options = await generateRegistrationOptions({
    rpName: ctx.config.rpName,
    rpID: ctx.config.rpID,
    userName: 'probex-owner',
    userDisplayName: 'Probex owner',
    attestationType: 'none',
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    timeout: CHALLENGE_TTL_MS,
  });
  await ctx.store.saveChallenge({
    challenge: options.challenge,
    purpose: 'register',
    sessionHash: null,
    actionDigest: null,
    expiresAt: new Date(ctx.now.getTime() + CHALLENGE_TTL_MS),
  });
  return options;
}

function clientChallenge(response: { response?: { clientDataJSON?: string } } | null | undefined): string | null {
  try {
    const data = JSON.parse(Buffer.from(response?.response?.clientDataJSON ?? '', 'base64url').toString('utf8'));
    return typeof data?.challenge === 'string' ? data.challenge : null;
  } catch {
    return null;
  }
}

export async function finishRegistration(
  ctx: ConsoleContext,
  setupCode: string,
  response: RegistrationResponseJSON,
  label: string,
): Promise<{ passkeyId: string }> {
  await checkSetup(ctx, setupCode);
  const challenge = clientChallenge(response);
  const stored = challenge ? await ctx.store.takeChallenge(challenge, 'register', ctx.now) : null;
  if (!stored) return fail(ctx, 'register_failed', null, 'unknown or expired challenge');
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: stored.challenge,
      expectedOrigin: ctx.config.origin,
      expectedRPID: ctx.config.rpID,
      requireUserVerification: true,
    });
  } catch (error) {
    return fail(ctx, 'register_failed', null, error instanceof Error ? error.message.slice(0, 200) : 'invalid response');
  }
  if (!verification.verified) return fail(ctx, 'register_failed', null, 'not verified');
  const { credential } = verification.registrationInfo;
  const inserted = await ctx.store.insertPasskeyCapped(
    {
      id: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      transports: credential.transports ?? [],
      label: label.trim().slice(0, 60) || 'Passkey',
    },
    MAX_PASSKEYS,
    ctx.now,
  );
  if (!inserted) throw new ConsoleRefused(404, 'Not found');
  await record(ctx, 'register_ok', credential.id);
  return { passkeyId: credential.id };
}

async function requestOptions(ctx: ConsoleContext, purpose: 'login' | 'action', sessionHash: string | null, digest: string | null) {
  const passkeys = await ctx.store.listPasskeys();
  if (passkeys.length === 0) throw new ConsoleRefused(404, 'Not found');
  const options = await generateAuthenticationOptions({
    rpID: ctx.config.rpID,
    allowCredentials: passkeys.map((p) => ({ id: p.id, transports: p.transports })),
    userVerification: 'required',
    timeout: CHALLENGE_TTL_MS,
  });
  await ctx.store.saveChallenge({
    challenge: options.challenge,
    purpose,
    sessionHash,
    actionDigest: digest,
    expiresAt: new Date(ctx.now.getTime() + CHALLENGE_TTL_MS),
  });
  return options;
}

/** Verifies an assertion against a stored, unused challenge. Returns the passkey id. */
async function verifyAssertion(
  ctx: ConsoleContext,
  response: AuthenticationResponseJSON,
  purpose: 'login' | 'action',
  check: (stored: { sessionHash: string | null; actionDigest: string | null }) => boolean,
): Promise<string> {
  const failKind: AuthEventKind = purpose === 'login' ? 'login_failed' : 'action_failed';
  const challenge = clientChallenge(response);
  const stored = challenge ? await ctx.store.takeChallenge(challenge, purpose, ctx.now) : null;
  if (!stored) return fail(ctx, failKind, null, 'unknown or expired challenge');
  if (!check(stored)) return fail(ctx, failKind, null, 'challenge is for another session or action');
  const passkey = (await ctx.store.listPasskeys()).find((p) => p.id === response.id);
  if (!passkey) return fail(ctx, failKind, null, 'unknown passkey');
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: stored.challenge,
      expectedOrigin: ctx.config.origin,
      expectedRPID: ctx.config.rpID,
      credential: { id: passkey.id, publicKey: passkey.publicKey, counter: passkey.counter, transports: passkey.transports },
      requireUserVerification: true,
    });
  } catch (error) {
    return fail(ctx, failKind, passkey.id, error instanceof Error ? error.message.slice(0, 200) : 'invalid response');
  }
  if (!verification.verified) return fail(ctx, failKind, passkey.id, 'not verified');
  await ctx.store.updateCounter(passkey.id, verification.authenticationInfo.newCounter);
  return passkey.id;
}

export async function beginLogin(ctx: ConsoleContext): Promise<PublicKeyCredentialRequestOptionsJSON> {
  await assertNotLocked(ctx);
  return requestOptions(ctx, 'login', null, null);
}

export async function finishLogin(ctx: ConsoleContext, response: AuthenticationResponseJSON): Promise<{ token: string; session: AdminSession }> {
  await assertNotLocked(ctx);
  const passkeyId = await verifyAssertion(ctx, response, 'login', () => true);
  await record(ctx, 'login_ok', passkeyId);
  return createSession(ctx.store, passkeyId, ctx.now);
}

/** Options for a fresh passkey check of one exact action, bound to this session. */
export async function beginActionConfirmation(
  ctx: ConsoleContext,
  session: AdminSession,
  action: ConsoleAction,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  await assertNotLocked(ctx);
  return requestOptions(ctx, 'action', session.tokenHash, actionDigest(action));
}

/**
 * Throws unless `response` is a fresh passkey check for exactly this action, asked for by this session. Every on-chain
 * or money action calls this first (PR 9), so a stolen session alone cannot act.
 */
export async function requireFreshPasskey(
  ctx: ConsoleContext,
  session: AdminSession,
  action: ConsoleAction,
  response: AuthenticationResponseJSON | null | undefined,
): Promise<void> {
  await assertNotLocked(ctx);
  if (!response) throw new ConsoleRefused(400, 'Passkey confirmation required');
  const digest = actionDigest(action);
  const passkeyId = await verifyAssertion(
    ctx,
    response,
    'action',
    (stored) => stored.sessionHash === session.tokenHash && stored.actionDigest === digest,
  );
  await record(ctx, 'action_confirmed', passkeyId, `${action.network}:${action.kind}:${digest.slice(0, 16)}`);
}
