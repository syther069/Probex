/**
 * Whether the mainnet pages show a private chain on this computer. True only in the development server: a production build,
 * previews included, replaces NODE_ENV by "production", so this is `false` there whatever is set. The second name is made by
 * next.config.mjs from EXCHANGE_LOCAL_URL. Safe for the browser.
 */
export function exchangeLocal(): boolean {
  return process.env.NODE_ENV === 'development' && process.env.NEXT_PUBLIC_EXCHANGE_LOCAL === 'true';
}

/** The private chain of `mainnet/server/examples/local.rs`. */
export const LOCAL_CHAIN = { id: 31_337, name: 'Arc (local copy)', rpcUrl: 'http://127.0.0.1:8545' } as const;
