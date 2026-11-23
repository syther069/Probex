/**
 * Writes the ArcSignal V2 deployment manifest for Arc mainnet from ON-CHAIN reads, so it cannot drift from what
 * is deployed. Rebuild plan, Phase 0 task 2. Format: docs/deployment-manifest.schema.json.
 *
 *   npx tsx scripts/write-v2-manifest.mts
 *       Read-only on chain. Writes deployments/arc-5042-v2.json and prints it.
 *
 *   npx tsx scripts/write-v2-manifest.mts --register --yes
 *       Also upserts the protocol_deployments row (chain 5042, protocol version 2) in the live Neon database with
 *       active_for_creation = false. This WRITES TO THE LIVE DATABASE: run it only with the owner's OK.
 *
 * Reads .env.local then .env. Needs NEXT_PUBLIC_ARCSIGNAL_V2_FACTORY_ADDRESS, PROTOCOL_ADMIN, and the operator
 * (RESOLVER_PRIVATE_KEY or MARKET_CREATOR). Every role is confirmed on chain before it is written. Refuses
 * compromised wallets. Private keys are never printed.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicClient, getAddress, http, isAddress, keccak256, parseAbi, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);

const RPC = process.env.NEXT_PUBLIC_ARC_RPC_URL?.trim() || 'https://rpc.mainnet.arc.io';
const CHAIN_ID = 5042;
const USDC = '0x3600000000000000000000000000000000000000';
// Configured index start for this deployment (HANDOFF.md, NEXT_PUBLIC_ARCSIGNAL_V2_DEPLOYMENT_BLOCK).
const DEPLOYMENT_BLOCK = process.env.NEXT_PUBLIC_ARCSIGNAL_V2_DEPLOYMENT_BLOCK?.trim() || '32234352';
// Last commit that changed src/contracts/v2 before the 2026-11-21 deployment; contracts are unchanged since.
const SOURCE_COMMIT = '4c94f7112016cb8fd15fb5938234b824e3d356b2';
const BROADCAST = join('broadcast', 'DeployArcSignalV2.s.sol', String(CHAIN_ID), 'run-latest.json');
const OUTPUT = join('deployments', `arc-${CHAIN_ID}-v2.json`);
const COMPROMISED = ['0x93c55fdc841835fb61b944c6970f334ad4a2a5d6', '0xa53ad24909d9e5f4ee015b90eaa0fba5c0b9a9a5'];

const FACTORY_ABI = parseAbi([
  'function categoryRegistry() view returns (address)',
  'function oraclePolicyRegistry() view returns (address)',
  'function feeController() view returns (address)',
  'function marketDeployer() view returns (address)',
  'function ammDeployer() view returns (address)',
  'function collateral() view returns (address)',
  'function maxMarketCollateral() view returns (uint256)',
  'function maxProtocolCollateral() view returns (uint256)',
  'function maxInitialLiquidity() view returns (uint256)',
  'function DEFAULT_ADMIN_ROLE() view returns (bytes32)',
  'function MARKET_CREATOR_ROLE() view returns (bytes32)',
  'function RESOLUTION_OPERATOR_ROLE() view returns (bytes32)',
  'function PAUSER_ROLE() view returns (bytes32)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
]);
const POLICY_ABI = parseAbi([
  'function getVersion(uint32 policyId, uint32 version) view returns ((address adapter, address oracle, address bondCurrency, bytes32 identifier, uint64 minLiveness, uint64 maxLiveness, uint128 minBond, bytes32 rulesHash, string rulesURI, bool activeForNewMarkets))',
]);
const FEE_ABI = parseAbi(['function treasury() view returns (address)', 'function latestFeeVersion() view returns (uint32)']);

function fail(message: string): never {
  console.error(`STOP: ${message}`);
  process.exit(1);
}
function address(value: string | undefined, label: string): Address {
  if (!value || !isAddress(value.trim())) fail(`${label} is missing or not an address`);
  const result = getAddress(value.trim());
  if (COMPROMISED.includes(result.toLowerCase())) fail(`${label} is a compromised wallet (${result})`);
  return result;
}

const client = createPublicClient({ transport: http(RPC, { retryCount: 3, retryDelay: 1000 }) });
const chainId = await client.getChainId();
if (chainId !== CHAIN_ID) fail(`RPC is chain ${chainId}, expected Arc mainnet ${CHAIN_ID}`);

const factory = address(process.env.NEXT_PUBLIC_ARCSIGNAL_V2_FACTORY_ADDRESS, 'NEXT_PUBLIC_ARCSIGNAL_V2_FACTORY_ADDRESS');
const admin = address(process.env.PROTOCOL_ADMIN, 'PROTOCOL_ADMIN');
const operatorKey = process.env.RESOLVER_PRIVATE_KEY?.trim();
const operator = operatorKey && /^0x[0-9a-fA-F]{64}$/.test(operatorKey)
  ? privateKeyToAccount(operatorKey as Hex).address
  : address(process.env.MARKET_CREATOR, 'MARKET_CREATOR');

// The broadcast file must describe this factory; its CREATE transaction is the deployment transaction.
if (!existsSync(BROADCAST)) fail(`${BROADCAST} not found`);
const broadcast = JSON.parse(readFileSync(BROADCAST, 'utf8'));
const factoryCreate = (broadcast.transactions ?? []).find((t: { contractName?: string; transactionType?: string }) =>
  t.contractName === 'ArcSignalFactoryV2' && t.transactionType === 'CREATE');
if (!factoryCreate || getAddress(factoryCreate.contractAddress) !== factory) fail(`${BROADCAST} does not contain the CREATE of factory ${factory}`);

const read = <T,>(fn: string, args: readonly unknown[] = []) =>
  client.readContract({ address: factory, abi: FACTORY_ABI, functionName: fn as never, args: args as never }) as Promise<T>;
const [categoryRegistry, oraclePolicyRegistry, feeController, marketDeployer, ammDeployer, collateral] = await Promise.all(
  ['categoryRegistry', 'oraclePolicyRegistry', 'feeController', 'marketDeployer', 'ammDeployer', 'collateral'].map((fn) => read<Address>(fn)),
);
if (collateral.toLowerCase() !== USDC) fail(`factory collateral is ${collateral}, expected USDC ${USDC}`);
const [maxMarketCollateral, maxProtocolCollateral, maxInitialLiquidity] = await Promise.all(
  ['maxMarketCollateral', 'maxProtocolCollateral', 'maxInitialLiquidity'].map((fn) => read<bigint>(fn)),
);
const policy = await client.readContract({ address: oraclePolicyRegistry, abi: POLICY_ABI, functionName: 'getVersion', args: [1, 1] });
if (policy.adapter.toLowerCase() !== policy.oracle.toLowerCase()) fail('policy adapter and oracle differ; this script expects the settlement oracle to be both');
const [treasury, feeVersion] = await Promise.all([
  client.readContract({ address: feeController, abi: FEE_ABI, functionName: 'treasury' }),
  client.readContract({ address: feeController, abi: FEE_ABI, functionName: 'latestFeeVersion' }),
]);

// Confirm every role on chain before writing it down.
const [adminRole, creatorRole, resolverRole, pauserRole] = await Promise.all(
  ['DEFAULT_ADMIN_ROLE', 'MARKET_CREATOR_ROLE', 'RESOLUTION_OPERATOR_ROLE', 'PAUSER_ROLE'].map((fn) => read<Hex>(fn)),
);
for (const [role, account, name] of [[adminRole, admin, 'protocolAdmin'], [pauserRole, admin, 'pauseGuardian'],
  [creatorRole, operator, 'marketCreator'], [resolverRole, operator, 'resolutionOperator']] as const) {
  if (!(await read<boolean>('hasRole', [role, account]))) fail(`${name} ${account} does not hold its role on the factory`);
}

const contracts: Record<string, Address> = {
  factory, marketDeployer, ammDeployer, categoryRegistry, oraclePolicyRegistry, feeController,
  oracleAdapter: policy.adapter, usdc: getAddress(USDC), optimisticOracle: policy.oracle, settlementOracle: policy.oracle,
};
const bytecodeHashes: Record<string, Hex> = {};
for (const [name, contract] of Object.entries(contracts)) {
  const code = await client.getCode({ address: contract });
  if (!code || code === '0x') fail(`${name} ${contract} has no code on chain`);
  bytecodeHashes[name] = keccak256(code);
}

const manifest = {
  protocolVersion: 2,
  chainId: CHAIN_ID,
  gitCommit: SOURCE_COMMIT,
  solcVersion: '0.8.35',
  deploymentBlock: DEPLOYMENT_BLOCK,
  deploymentTransactionHash: factoryCreate.hash as Hex,
  contracts,
  roles: { protocolAdmin: admin, marketCreator: operator, resolutionOperator: operator, pauseGuardian: admin, treasury: getAddress(treasury) },
  limits: {
    maxMarketCollateral: maxMarketCollateral.toString(),
    maxProtocolCollateral: maxProtocolCollateral.toString(),
    maxInitialLiquidity: maxInitialLiquidity.toString(),
  },
  policyVersions: { categories: 1, oraclePolicy: 1, fees: Number(feeVersion) },
  bytecodeHashes,
};

mkdirSync('deployments', { recursive: true });
writeFileSync(OUTPUT, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${OUTPUT}`);
console.log(JSON.stringify(manifest, null, 2));

if (process.argv.includes('--register')) {
  if (!process.argv.includes('--yes')) fail('--register writes to the live database; add --yes once the owner has approved');
  const { neon } = await import('@neondatabase/serverless');
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) fail('DATABASE_URL is not set');
  const sql = neon(url);
  const rows = await sql`
    insert into protocol_deployments (chain_id, protocol_version, factory_address, deployment_block, deployment_tx_hash, bytecode_manifest, active_for_creation)
    values (${CHAIN_ID}, 2, ${factory.toLowerCase()}, ${DEPLOYMENT_BLOCK}, ${manifest.deploymentTransactionHash}, ${JSON.stringify(manifest)}::jsonb, false)
    on conflict (chain_id, protocol_version) do update set factory_address = excluded.factory_address,
      deployment_block = excluded.deployment_block, deployment_tx_hash = excluded.deployment_tx_hash,
      bytecode_manifest = excluded.bytecode_manifest, active_for_creation = excluded.active_for_creation
    returning chain_id, protocol_version, factory_address, deployment_block, active_for_creation`;
  console.log('Registered:', JSON.stringify(rows[0]));
}
