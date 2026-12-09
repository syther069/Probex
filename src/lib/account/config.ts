/** Probex accounts (Circle smart accounts). Everything here is public build-time config; the flag defaults to off. */
export const ACCOUNTS_ENABLED = process.env.NEXT_PUBLIC_ENABLE_PROBEX_ACCOUNTS === 'true';
export const CIRCLE_CLIENT_KEY = process.env.NEXT_PUBLIC_CIRCLE_CLIENT_KEY ?? '';
export const CIRCLE_CLIENT_URL = process.env.NEXT_PUBLIC_CIRCLE_CLIENT_URL ?? '';
export const CIRCLE_CONFIGURED = Boolean(CIRCLE_CLIENT_KEY && CIRCLE_CLIENT_URL);
/** Arc Testnet only for now. */
export const ACCOUNT_CHAIN_ID = 5042002;
