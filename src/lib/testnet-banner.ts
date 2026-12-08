export const TESTNET_BANNER_TEXT =
  'Probex runs on Arc Testnet with test USDC, which has no real value. Mainnet comes after the contracts are audited.';

/** Public pages show the banner. Operator pages under /ops do not. */
export function shouldShowTestnetBanner(pathname: string): boolean {
  return !(pathname === '/ops' || pathname.startsWith('/ops/'));
}
