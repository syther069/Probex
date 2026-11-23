export function isMarketAutomationEnabled(value: string | undefined) {
  return value?.trim().toLowerCase() === 'true';
}

/**
 * Whether any cron job may sign a transaction against the legacy V1 contract.
 *
 * V1 is paused and its owner keys are compromised (HANDOFF.md, incident 2026-11-20), so V1 writes
 * are never allowed on mainnet, and on testnet only when ENABLE_V1_WRITES is explicitly true.
 * Fails closed for any other value.
 */
export function isV1WriteAllowed(flag: string | undefined, isTestnet: boolean) {
  return isTestnet && flag?.trim().toLowerCase() === 'true';
}

export const V1_WRITES_DISABLED_REASON =
  'Legacy V1 writes are disabled. Mainnet never writes to V1; testnet needs ENABLE_V1_WRITES=true.';
