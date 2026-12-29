/**
 * Whether the mainnet pages show a private chain on this computer. True only in the development server: a production build,
 * previews included, replaces NODE_ENV by "production", so this is `false` there whatever is set. The second name is made by
 * next.config.mjs from EXCHANGE_LOCAL_URL. Safe for the browser.
 */
export function exchangeLocal(): boolean {
  return process.env.NODE_ENV === 'development' && process.env.NEXT_PUBLIC_EXCHANGE_LOCAL === 'true';
}

/**
 * The private chain of `mainnet/server/examples/local.rs`. A fresh chain puts the exchange at the same address every time, and
 * that program stops when it is another one. So the site knows it by itself and never asks the server for it.
 */
export const LOCAL_CHAIN = { id: 31_337, name: 'Arc (local copy)', rpcUrl: 'http://127.0.0.1:8545', exchange: '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512' } as const;
