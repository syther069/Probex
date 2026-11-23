import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPROMISED_WALLETS } from '@/lib/status-labels';

/**
 * Guards the committed mainnet V2 deployment manifest (deployments/arc-5042-v2.json), written from on-chain reads
 * by scripts/write-v2-manifest.mts. Checks the rules of docs/deployment-manifest.schema.json directly
 * (the repo has no JSON-schema library) plus the facts recorded in HANDOFF.md for the 2026-11-21 deployment.
 */
const root = process.cwd();
const manifest = JSON.parse(readFileSync(join(root, 'deployments', 'arc-5042-v2.json'), 'utf8'));
const schema = JSON.parse(readFileSync(join(root, 'docs', 'deployment-manifest.schema.json'), 'utf8'));

const ADDRESS = /^0x[a-fA-F0-9]{40}$/;
const HASH = /^0x[a-fA-F0-9]{64}$/;
const HANDOFF = {
  factory: '0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2',
  settlementOracle: '0xF3c02435b3d643CcEeBE29AF45A8E4679E92CE10',
  categoryRegistry: '0xf555b4787a6e46a0884664cbe079C7947fA840a6',
  oraclePolicyRegistry: '0x3Cebd30365cA522ee74961Fb7838451Fd1405c02',
  feeController: '0x40966ba84C684cf3C36cD48c8613472c42f13423',
  marketDeployer: '0xAd3954114552a584839FD0397765E430DFc9Bd4b',
  ammDeployer: '0x1D55F3edA31E8853572E41852F00182eC045e1ef',
};
const lower = (value: unknown) => String(value).toLowerCase();

describe('mainnet V2 deployment manifest', () => {
  it('has every top-level field the schema requires, and nothing else', () => {
    for (const key of schema.required) expect(manifest, `missing ${key}`).toHaveProperty(key);
    for (const key of Object.keys(manifest)) expect(Object.keys(schema.properties), `unexpected ${key}`).toContain(key);
  });

  it('describes the fresh 2026-11-21 Arc mainnet deployment', () => {
    expect(manifest.protocolVersion).toBe(2);
    expect(manifest.chainId).toBe(5042);
    expect(manifest.solcVersion).toBe('0.8.35');
    expect(manifest.deploymentBlock).toBe('32234352');
    expect(manifest.gitCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(manifest.deploymentTransactionHash).toMatch(HASH);
    for (const [name, address] of Object.entries(HANDOFF)) expect(lower(manifest.contracts[name]), name).toBe(lower(address));
    expect(lower(manifest.contracts.usdc)).toBe('0x3600000000000000000000000000000000000000');
  });

  it('points the oracle adapter and optimistic oracle at the settlement oracle (one contract does both)', () => {
    expect(lower(manifest.contracts.oracleAdapter)).toBe(lower(HANDOFF.settlementOracle));
    expect(lower(manifest.contracts.optimisticOracle)).toBe(lower(HANDOFF.settlementOracle));
  });

  it('lists every required contract and role as a valid address', () => {
    for (const key of schema.properties.contracts.required) expect(manifest.contracts[key], key).toMatch(ADDRESS);
    for (const key of schema.properties.roles.required) expect(manifest.roles[key], key).toMatch(ADDRESS);
    for (const value of Object.values(manifest.contracts)) expect(value).toMatch(ADDRESS);
    for (const value of Object.values(manifest.roles)) expect(value).toMatch(ADDRESS);
  });

  it('uses no compromised wallet anywhere', () => {
    const all = [...Object.values(manifest.contracts), ...Object.values(manifest.roles)].map(lower);
    for (const wallet of COMPROMISED_WALLETS) expect(all).not.toContain(wallet);
  });

  it('has an on-chain bytecode hash for every contract', () => {
    for (const key of Object.keys(manifest.contracts)) expect(manifest.bytecodeHashes[key], key).toMatch(HASH);
  });

  it('records numeric limits and policy versions', () => {
    for (const key of schema.properties.limits.required) expect(manifest.limits[key], key).toMatch(/^[0-9]+$/);
    for (const key of schema.properties.policyVersions.required) expect(Number.isInteger(manifest.policyVersions[key]), key).toBe(true);
  });
});
