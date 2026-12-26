import type { Address, PublicClient } from 'viem';
import { ARCSIGNAL_FACTORY_V2_ABI, ORACLE_POLICY_REGISTRY_V2_ABI } from '@/lib/contracts-v2';

const ORACLE_FACTORY_ABI = [{ type: 'function', name: 'factory', stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'address' }] }] as const;

export type SettlementReadiness = { ready: true; adapter: Address; oracle: Address } | { ready: false; reason: string };

export function v2OraclePolicyVersion(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.ARCSIGNAL_V2_ORACLE_POLICY_VERSION || 1);
  return Number.isInteger(n) && n > 0 ? n : 1;
}

/**
 * A V2 market may only be created if it can actually be settled: settlement is switched on, the
 * oracle policy is active, and the policy's oracle is a real contract the adapter points to.
 * Mainnet on 2026-11-20 failed this: the oracle was a plain wallet, so every result request reverts.
 */
export async function checkV2SettlementReady(input: {
  client: Pick<PublicClient, 'readContract' | 'getCode'>;
  factory: Address;
  policyId: number;
  policyVersion: number;
  env?: Record<string, string | undefined>;
  /** V2.1: the oracle only accepts requests from markets of the factory it is bound to (review M7). */
  requireOracleFactory?: boolean;
  /** The switch that must be on for these markets to be settled. V3 is settled only from the owner console. */
  flag?: 'ENABLE_V2_SETTLEMENT' | 'ENABLE_X_INTENTS_SETTLE';
}): Promise<SettlementReadiness> {
  const env = input.env ?? process.env;
  const flag = input.flag ?? 'ENABLE_V2_SETTLEMENT';
  if (env[flag] !== 'true') return { ready: false, reason: `${flag} is not true` };
  try {
    const registry = await input.client.readContract({ address: input.factory, abi: ARCSIGNAL_FACTORY_V2_ABI, functionName: 'oraclePolicyRegistry' }) as Address;
    const active = await input.client.readContract({ address: registry, abi: ORACLE_POLICY_REGISTRY_V2_ABI, functionName: 'isActive', args: [input.policyId, input.policyVersion] });
    if (!active) return { ready: false, reason: `Oracle policy ${input.policyId} v${input.policyVersion} is not active` };
    const policy = await input.client.readContract({ address: registry, abi: ORACLE_POLICY_REGISTRY_V2_ABI, functionName: 'getVersion', args: [input.policyId, input.policyVersion] }) as { adapter: Address; oracle: Address };
    const [adapterCode, oracleCode] = await Promise.all([input.client.getCode({ address: policy.adapter }), input.client.getCode({ address: policy.oracle })]);
    if (!adapterCode || adapterCode === '0x') return { ready: false, reason: 'Oracle adapter has no contract code' };
    if (!oracleCode || oracleCode === '0x') return { ready: false, reason: `Oracle ${policy.oracle} has no contract code, so results can never be requested` };
    if (input.requireOracleFactory) {
      const bound = await input.client.readContract({ address: policy.oracle, abi: ORACLE_FACTORY_ABI, functionName: 'factory' }) as Address;
      if (String(bound).toLowerCase() !== input.factory.toLowerCase()) {
        return { ready: false, reason: `Oracle factory is ${bound}, not ${input.factory}, so result requests would revert` };
      }
    }
    return { ready: true, adapter: policy.adapter, oracle: policy.oracle };
  } catch (error) {
    return { ready: false, reason: `Could not verify V2 settlement: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}` };
  }
}

/** Returns an error message when the RPC's chain differs from the configured one, else null. */
export function chainMismatch(rpcChainId: number | null, configuredChainId: number): string | null {
  if (rpcChainId === null) return 'Could not read the RPC chain id; refusing to index.';
  return rpcChainId === configuredChainId ? null
    : `RPC is chain ${rpcChainId} but Probex is configured for chain ${configuredChainId}; refusing to index.`;
}

/** Dispute bond for new V2 markets, from ARCSIGNAL_V2_DISPUTE_BOND_USDC (default 25 USDC), in 6-decimal units. */
export function v2DisputeBond(env: Record<string, string | undefined> = process.env): bigint {
  const usdc = Number(env.ARCSIGNAL_V2_DISPUTE_BOND_USDC || 25);
  if (!Number.isFinite(usdc) || usdc < 1 || usdc > 10_000) return 25_000_000n;
  return BigInt(Math.round(usdc * 1_000_000));
}
