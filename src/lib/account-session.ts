import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getAddress, isAddress, type Address } from 'viem';

export const SESSION_COOKIE = 'probex_session';
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const SIGN_IN_TTL_MS = 10 * 60_000;
const SIGN_IN_CHAIN_ID = 5042002;
const CLOCK_SKEW_MS = 60_000;

export function accountsEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_PROBEX_ACCOUNTS === 'true';
}

/** The session secret, or null when missing or shorter than 32 characters. */
export function getSessionSecret(): string | null {
  const secret = process.env.ACCOUNT_SESSION_SECRET?.trim() ?? '';
  return secret.length >= 32 ? secret : null;
}

function requireSecret(): string {
  const secret = getSessionSecret();
  if (!secret) throw new Error('ACCOUNT_SESSION_SECRET is missing or too short');
  return secret;
}

function mac(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

function macEquals(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function composeMessage(address: string, nonce: string, issued: string, expires: string, token: string): string {
  return [
    'Sign in to Probex',
    '',
    `Account: ${address}`,
    `Nonce: ${nonce}`,
    `Issued: ${issued}`,
    `Expires: ${expires}`,
    `Chain: ${SIGN_IN_CHAIN_ID}`,
    `Token: ${token}`,
  ].join('\n');
}

const TITLE = 'Sign in to Probex\n\n';
/** Shown by the wallet above the signed fields. A passkey account never shows its message, so only wallets get it. */
const WALLET_TEXT = [
  'This is free. It is not a transaction, costs no gas and moves nothing.',
  'It proves this wallet is yours, so only you can change your Probex profile.',
  'You stay signed in on this device for 30 days.',
].join('\n') + '\n\n';

/** `wallet`: with the plain explanation for the person who reads it in their wallet. The signed fields are the same. */
export function buildSignInMessage(address: Address, now: Date, { wallet = false }: { wallet?: boolean } = {}): string {
  const secret = requireSecret();
  const nonce = randomBytes(16).toString('hex');
  const issued = now.toISOString();
  const expires = new Date(now.getTime() + SIGN_IN_TTL_MS).toISOString();
  const token = mac(secret, `${address.toLowerCase()}|${nonce}|${expires}`);
  const message = composeMessage(address, nonce, issued, expires, token);
  return wallet ? message.replace(TITLE, TITLE + WALLET_TEXT) : message;
}

export function checkSignInMessage(
  signed: string,
  address: Address,
  now: Date,
): { ok: true } | { ok: false; reason: string } {
  const secret = getSessionSecret();
  if (!secret) return { ok: false, reason: 'Sessions are not configured' };
  const message = signed.startsWith(TITLE + WALLET_TEXT) ? signed.replace(WALLET_TEXT, '') : signed;
  const m = /^Sign in to Probex\n\nAccount: (0x[0-9a-fA-F]{40})\nNonce: ([0-9a-f]{32})\nIssued: (\S+)\nExpires: (\S+)\nChain: (\d+)\nToken: ([0-9a-f]{64})$/.exec(message);
  if (!m) return { ok: false, reason: 'Malformed sign-in message' };
  const [, msgAddress, nonce, issued, expires, chain, token] = m;
  if (msgAddress.toLowerCase() !== address.toLowerCase()) return { ok: false, reason: 'Address mismatch' };
  if (Number(chain) !== SIGN_IN_CHAIN_ID) return { ok: false, reason: 'Wrong chain' };
  const expected = mac(secret, `${msgAddress.toLowerCase()}|${nonce}|${expires}`);
  if (!macEquals(expected, token)) return { ok: false, reason: 'Invalid token' };
  const expiresMs = Date.parse(expires);
  const issuedMs = Date.parse(issued);
  if (!Number.isFinite(expiresMs) || !Number.isFinite(issuedMs)) return { ok: false, reason: 'Malformed sign-in message' };
  // Rebuild so any reformatting of the signed fields is rejected.
  if (composeMessage(msgAddress, nonce, issued, expires, token) !== message) return { ok: false, reason: 'Malformed sign-in message' };
  if (expiresMs - issuedMs !== SIGN_IN_TTL_MS) return { ok: false, reason: 'Invalid lifetime' };
  if (now.getTime() >= expiresMs) return { ok: false, reason: 'Sign-in message expired' };
  if (issuedMs > now.getTime() + CLOCK_SKEW_MS) return { ok: false, reason: 'Sign-in message not yet valid' };
  return { ok: true };
}

/** `<address lowercase>.<expiry ms>.<HMAC hex>` */
export function sessionCookieValue(address: Address, now: Date): string {
  const secret = requireSecret();
  const addr = address.toLowerCase();
  const expiry = now.getTime() + SESSION_MAX_AGE_SECONDS * 1000;
  return `${addr}.${expiry}.${mac(secret, `${addr}|${expiry}`)}`;
}

export function readSessionAddress(cookieValue: string | undefined, now: Date): Address | null {
  const secret = getSessionSecret();
  if (!secret || !cookieValue) return null;
  const parts = cookieValue.split('.');
  if (parts.length !== 3) return null;
  const [addr, expiryText, token] = parts;
  if (!/^0x[0-9a-f]{40}$/.test(addr) || !/^\d{1,16}$/.test(expiryText)) return null;
  if (!macEquals(mac(secret, `${addr}|${expiryText}`), token)) return null;
  if (now.getTime() >= Number(expiryText)) return null;
  return isAddress(addr) ? getAddress(addr) : null;
}

/** Pulls the session address out of a request's Cookie header. */
export function readSessionAddressFromRequest(req: Request, now: Date = new Date()): Address | null {
  const header = req.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === SESSION_COOKIE) {
      return readSessionAddress(part.slice(i + 1).trim(), now);
    }
  }
  return null;
}

function isLocalRequest(req: Request): boolean {
  const host = new URL(req.url).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.localhost');
}

export function sessionSetCookie(req: Request, value: string): string {
  return [
    `${SESSION_COOKIE}=${value}`,
    'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
    ...(isLocalRequest(req) ? [] : ['Secure']),
  ].join('; ');
}

export function sessionClearCookie(req: Request): string {
  return [
    `${SESSION_COOKIE}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0',
    ...(isLocalRequest(req) ? [] : ['Secure']),
  ].join('; ');
}
