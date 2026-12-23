/** Small pure helpers for what a market page says about liquidity, version and who decides disputes. */

/**
 * USDC actually held by the market. V2 outcome-token reserves are token counts, not USDC (seeding 5 USDC mints
 * 5 YES + 5 NO), so liquidity is the indexed collateral. Takes raw 6-decimal values.
 */
export function marketLiquidityUsdc(...raw: Array<string | bigint | null | undefined>): number {
  let total = 0n;
  for (const value of raw) {
    try {
      const n = BigInt(value ?? 0);
      if (n > 0n) total += n;
    } catch {
      // not a raw integer: ignore
    }
  }
  return Number(total) / 1e6;
}

/** V2.1 and V3 share protocol version 2 on chain; a non-null trading cutoff tells them apart from V2, and V3 has its own network. */
export function versionBadge(isV2: boolean, tradingCutoff: number | null | undefined, v3 = false): 'V3' | 'V2.1' | 'V2' | 'V1 Legacy' {
  if (v3) return 'V3';
  if (!isV2) return 'V1 Legacy';
  return tradingCutoff === null || tradingCutoff === undefined ? 'V2' : 'V2.1';
}

export type ArbiterMode = 'operator' | 'multisig' | 'single-arbiter';

/** NEXT_PUBLIC_V2_SINGLE_OPERATOR wins; multisig is claimed only when NEXT_PUBLIC_V2_ARBITER_MULTISIG is exactly true. */
export function arbiterMode(flags: { singleOperator?: boolean; multisig?: boolean }): ArbiterMode {
  if (flags.singleOperator === true) return 'operator';
  return flags.multisig === true ? 'multisig' : 'single-arbiter';
}

export function arbiterSentence(mode: ArbiterMode): string {
  if (mode === 'multisig') return 'a multisig arbiter';
  if (mode === 'operator') return 'the Probex operator';
  return 'the settlement arbiter (one wallet operated by the Probex team)';
}
