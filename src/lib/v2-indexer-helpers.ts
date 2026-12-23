export const V2_MARKET_STATES = ['OPEN', 'CLOSED', 'RESOLVED', 'VOIDED'] as const;
export const V2_ORACLE_STATES = ['NONE', 'REQUESTED', 'PROPOSED', 'DISPUTED', 'SETTLED'] as const;
export const V2_OUTCOMES = [null, 'YES', 'NO', 'UNDETERMINED'] as const;

export function v2MarketStateLabel(value: number) {
  const label = V2_MARKET_STATES[value];
  if (!label) throw new Error(`Unknown V2 market state: ${value}`);
  return label;
}

export function v2OracleStateLabel(value: number) {
  const label = V2_ORACLE_STATES[value];
  if (!label) throw new Error(`Unknown V2 oracle state: ${value}`);
  return label;
}

export function v2OutcomeLabel(value: number) {
  if (!Number.isInteger(value) || value < 0 || value >= V2_OUTCOMES.length) {
    throw new Error(`Unknown V2 outcome: ${value}`);
  }
  return V2_OUTCOMES[value];
}

export function serializeV2EventArgs(args: unknown): string {
  return JSON.stringify(args, (_key, value) => typeof value === 'bigint' ? value.toString() : value);
}

export function v2ChunkEnd(fromBlock: bigint, finalizedHead: bigint, chunkSize: bigint) {
  if (fromBlock < 0n || finalizedHead < 0n || chunkSize <= 0n) throw new Error('Invalid V2 index range');
  const candidate = fromBlock + chunkSize - 1n;
  return candidate < finalizedHead ? candidate : finalizedHead;
}

/**
 * Cursor ids in sync_state for the two indexers that share the V2 tables. The V2 ids are unchanged (testnet keeps
 * its historic 'arc-v2'); V2.1 gets its own (rebuild plan Phase 4), and so does V3 (mainnet plan PR 13).
 */
export function v2IndexSyncIds(chainId: bigint): { v2: string; v2_1: string; v3: string } {
  return { v2: chainId === 5042002n ? 'arc-v2' : `arc-v2:${chainId}`, v2_1: `arc-v2.1:${chainId}`, v3: `arc-v3:${chainId}` };
}
