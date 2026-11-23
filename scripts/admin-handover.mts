/**
 * Move ArcSignal V2 admin power from the single hot admin key to a Safe multisig on Arc mainnet.
 * Rebuild plan, Phase 0 task 1. Dry run by default: nothing is sent without --broadcast.
 *
 *   npx tsx scripts/admin-handover.mts --verify [--safe 0xSAFE]
 *       Read-only. Shows who holds every admin role, the oracle roles and the fee treasury.
 *
 *   npx tsx scripts/admin-handover.mts --create-safe --owners 0xA,0xB,0xC --threshold 2 [--salt 0] [--broadcast]
 *       Creates a Safe (v1.4.1 SafeL2, deployed on Arc at the canonical addresses) through the Safe proxy
 *       factory. The dry run prints the address the Safe will get. The transaction is paid by ADMIN_PRIVATE_KEY.
 *
 *   npx tsx scripts/admin-handover.mts --handover --safe 0xSAFE [--broadcast]
 *       Grants every admin role to the Safe, checks the grant on chain, and only then renounces it from the hot
 *       admin key. On the settlement oracle it sets treasury, then arbiter, then owner (owner last: one step,
 *       no undo). On the fee controller it proposes the Safe as treasury; the Safe itself must later call
 *       acceptTreasury().
 *
 * Reads .env.local then .env. Needs NEXT_PUBLIC_ARCSIGNAL_V2_FACTORY_ADDRESS, and ADMIN_PRIVATE_KEY to broadcast
 * (PROTOCOL_ADMIN is enough for a dry run). Refuses compromised wallets and any chain other than Arc mainnet.
 * Private keys are never printed.
 */
import { existsSync } from 'node:fs';
import {
  createPublicClient, createWalletClient, defineChain, encodeFunctionData, getAddress, http, isAddress, parseAbi,
  parseGwei, zeroAddress, type Address, type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);

// ---------------------------------------------------------------- constants

const RPC = process.env.NEXT_PUBLIC_ARC_RPC_URL?.trim() || 'https://rpc.mainnet.arc.io';
const CHAIN_ID = 5042;
// Same list as src/lib/status-labels.ts (HANDOFF.md incident 2026-11-20).
const COMPROMISED = ['0x93c55fdc841835fb61b944c6970f334ad4a2a5d6', '0xa53ad24909d9e5f4ee015b90eaa0fba5c0b9a9a5'];
// Safe v1.4.1 canonical deployments (bytecode confirmed on Arc mainnet 2026-11-24).
const SAFE_L2_SINGLETON = '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762' as Address;
const SAFE_PROXY_FACTORY = '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67' as Address;
const SAFE_FALLBACK_HANDLER = '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99' as Address; // CompatibilityFallbackHandler
// Arc needs maxFeePerGas >= 20 gwei (docs.arc.io gas-and-fees). The cap bounds the worst case.
const FEES = { maxFeePerGas: parseGwei(process.env.HANDOVER_MAX_GAS_GWEI ?? '30'), maxPriorityFeePerGas: parseGwei('2') };

const arc = defineChain({
  id: CHAIN_ID, name: 'Arc', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});

const ACCESS_ABI = parseAbi([
  'function DEFAULT_ADMIN_ROLE() view returns (bytes32)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function grantRole(bytes32 role, address account)',
  'function renounceRole(bytes32 role, address callerConfirmation)',
]);
const FACTORY_ABI = parseAbi([
  'function categoryRegistry() view returns (address)',
  'function oraclePolicyRegistry() view returns (address)',
  'function feeController() view returns (address)',
  'function MARKET_CREATOR_ROLE() view returns (bytes32)',
  'function RESOLUTION_OPERATOR_ROLE() view returns (bytes32)',
  'function PAUSER_ROLE() view returns (bytes32)',
]);
const REGISTRY_ABI = parseAbi([
  'function CATEGORY_ADMIN_ROLE() view returns (bytes32)',
  'function ORACLE_POLICY_ADMIN_ROLE() view returns (bytes32)',
  'function getVersion(uint32 policyId, uint32 version) view returns ((address adapter, address oracle, address rewardCurrency, bytes32 identifier, uint64 minLiveness, uint64 maxLiveness, uint128 minBond, bytes32 rulesHash, string rulesURI, bool active))',
]);
const FEE_ABI = parseAbi([
  'function FEE_ADMIN_ROLE() view returns (bytes32)',
  'function treasury() view returns (address)',
  'function pendingTreasury() view returns (address account, uint64 executableAt)',
  'function proposeTreasury(address nextTreasury)',
]);
const ORACLE_ABI = parseAbi([
  'function owner() view returns (address)',
  'function arbiter() view returns (address)',
  'function treasury() view returns (address)',
  'function proposer() view returns (address)',
  'function setOwner(address)',
  'function setArbiter(address)',
  'function setTreasury(address)',
]);
const SAFE_ABI = parseAbi([
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function VERSION() view returns (string)',
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address proxy)',
]);

// ---------------------------------------------------------------- helpers

function fail(message: string): never {
  console.error(`STOP: ${message}`);
  process.exit(1);
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function checkedAddress(value: string | undefined, label: string): Address {
  if (!value || !isAddress(value.trim())) fail(`${label} is missing or not an address`);
  const address = getAddress(value.trim());
  if (COMPROMISED.includes(address.toLowerCase())) fail(`${label} is a compromised wallet (${address})`);
  return address;
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

const broadcast = process.argv.includes('--broadcast');
const client = createPublicClient({ chain: arc, transport: http(RPC, { retryCount: 3, retryDelay: 1000 }) });
const hasCode = async (address: Address) => {
  const code = await client.getCode({ address }).catch(() => undefined);
  return Boolean(code && code !== '0x');
};

const chainId = await client.getChainId();
if (chainId !== CHAIN_ID) fail(`RPC is chain ${chainId}, expected Arc mainnet ${CHAIN_ID}`);

const adminKey = process.env.ADMIN_PRIVATE_KEY?.trim();
const adminAccount = adminKey && /^0x[0-9a-fA-F]{64}$/.test(adminKey) ? privateKeyToAccount(adminKey as Hex) : null;
const admin = adminAccount?.address ?? checkedAddress(process.env.PROTOCOL_ADMIN, 'PROTOCOL_ADMIN');
if (COMPROMISED.includes(admin.toLowerCase())) fail(`admin key is a compromised wallet (${admin})`);
if (broadcast && !adminAccount) fail('ADMIN_PRIVATE_KEY is missing or invalid; it is needed to broadcast');
const operatorKey = process.env.RESOLVER_PRIVATE_KEY?.trim();
const operator = operatorKey && /^0x[0-9a-fA-F]{64}$/.test(operatorKey)
  ? privateKeyToAccount(operatorKey as Hex).address
  : (process.env.MARKET_CREATOR?.trim() as Address | undefined);
const wallet = adminAccount ? createWalletClient({ account: adminAccount, chain: arc, transport: http(RPC) }) : null;

type Step = { label: string; address: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[] };

/** Simulates a call from the admin. With --broadcast, sends it and waits for a successful receipt. */
async function run(step: Step) {
  const data = encodeFunctionData({ abi: step.abi as never, functionName: step.functionName as never, args: step.args as never });
  try {
    await client.call({ account: admin, to: step.address, data });
  } catch (error) {
    fail(`${step.label} would revert: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
  }
  if (!broadcast || !wallet) {
    console.log(`  [dry run] ${step.label}`);
    return;
  }
  const hash = await wallet.sendTransaction({ to: step.address, data, ...FEES });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') fail(`${step.label} reverted on chain (${hash})`);
  console.log(`  [sent] ${step.label}  tx ${hash}`);
}

// ---------------------------------------------------------------- contract discovery

const factory = checkedAddress(process.env.NEXT_PUBLIC_ARCSIGNAL_V2_FACTORY_ADDRESS, 'NEXT_PUBLIC_ARCSIGNAL_V2_FACTORY_ADDRESS');
const policyVersion = Number(process.env.ARCSIGNAL_V2_ORACLE_POLICY_VERSION ?? 1);

async function discover() {
  const [categoryRegistry, oraclePolicyRegistry, feeController] = await Promise.all([
    client.readContract({ address: factory, abi: FACTORY_ABI, functionName: 'categoryRegistry' }),
    client.readContract({ address: factory, abi: FACTORY_ABI, functionName: 'oraclePolicyRegistry' }),
    client.readContract({ address: factory, abi: FACTORY_ABI, functionName: 'feeController' }),
  ]);
  const policy = await client.readContract({ address: oraclePolicyRegistry, abi: REGISTRY_ABI, functionName: 'getVersion', args: [1, policyVersion] });
  const read = (abi: readonly unknown[], address: Address, fn: string) =>
    client.readContract({ address, abi: abi as never, functionName: fn as never }) as Promise<Hex>;
  const defaultAdmin = await read(ACCESS_ABI, factory, 'DEFAULT_ADMIN_ROLE');
  // Every AccessControl role an admin holds, per contract, in the order they should move.
  const accessContracts: { name: string; address: Address; roles: { name: string; id: Hex }[] }[] = [
    { name: 'Factory', address: factory, roles: [
      { name: 'PAUSER_ROLE', id: await read(FACTORY_ABI, factory, 'PAUSER_ROLE') },
      { name: 'DEFAULT_ADMIN_ROLE', id: defaultAdmin },
    ] },
    { name: 'Category registry', address: categoryRegistry, roles: [
      { name: 'CATEGORY_ADMIN_ROLE', id: await read(REGISTRY_ABI, categoryRegistry, 'CATEGORY_ADMIN_ROLE') },
      { name: 'DEFAULT_ADMIN_ROLE', id: defaultAdmin },
    ] },
    { name: 'Oracle policy registry', address: oraclePolicyRegistry, roles: [
      { name: 'ORACLE_POLICY_ADMIN_ROLE', id: await read(REGISTRY_ABI, oraclePolicyRegistry, 'ORACLE_POLICY_ADMIN_ROLE') },
      { name: 'DEFAULT_ADMIN_ROLE', id: defaultAdmin },
    ] },
    { name: 'Fee controller', address: feeController, roles: [
      { name: 'FEE_ADMIN_ROLE', id: await read(FEE_ABI, feeController, 'FEE_ADMIN_ROLE') },
      { name: 'DEFAULT_ADMIN_ROLE', id: defaultAdmin },
    ] },
  ];
  const operatorRoles = [
    { name: 'MARKET_CREATOR_ROLE', id: await read(FACTORY_ABI, factory, 'MARKET_CREATOR_ROLE') },
    { name: 'RESOLUTION_OPERATOR_ROLE', id: await read(FACTORY_ABI, factory, 'RESOLUTION_OPERATOR_ROLE') },
  ];
  return { feeController, oracle: policy.oracle, accessContracts, operatorRoles };
}

const hasRole = (address: Address, role: Hex, account: Address) =>
  client.readContract({ address, abi: ACCESS_ABI, functionName: 'hasRole', args: [role, account] });

// ---------------------------------------------------------------- commands

async function verify(safe?: Address) {
  const c = await discover();
  const holders: [string, Address | undefined][] = [['admin', admin], ['operator', operator], ['safe', safe],
    ...COMPROMISED.map((a, i): [string, Address] => [`compromised#${i + 1}`, getAddress(a)])];
  console.log(`Arc mainnet ${CHAIN_ID}  factory ${factory}  oracle policy 1 v${policyVersion}`);
  for (const contract of c.accessContracts) {
    for (const role of contract.roles) {
      const held = [];
      for (const [name, account] of holders) if (account && await hasRole(contract.address, role.id, account)) held.push(`${name} ${short(account)}`);
      console.log(`  ${contract.name.padEnd(22)} ${role.name.padEnd(26)} ${held.join(', ') || 'none of the known wallets'}`);
    }
  }
  for (const role of c.operatorRoles) {
    const held = [];
    for (const [name, account] of holders) if (account && await hasRole(factory, role.id, account)) held.push(`${name} ${short(account)}`);
    console.log(`  ${'Factory'.padEnd(22)} ${role.name.padEnd(26)} ${held.join(', ') || 'none of the known wallets'}`);
  }
  const [owner, arbiter, oTreasury, proposer, feeTreasury, pending] = await Promise.all([
    client.readContract({ address: c.oracle, abi: ORACLE_ABI, functionName: 'owner' }),
    client.readContract({ address: c.oracle, abi: ORACLE_ABI, functionName: 'arbiter' }),
    client.readContract({ address: c.oracle, abi: ORACLE_ABI, functionName: 'treasury' }),
    client.readContract({ address: c.oracle, abi: ORACLE_ABI, functionName: 'proposer' }),
    client.readContract({ address: c.feeController, abi: FEE_ABI, functionName: 'treasury' }),
    client.readContract({ address: c.feeController, abi: FEE_ABI, functionName: 'pendingTreasury' }),
  ]);
  const tag = async (a: Address) => `${a}${(await hasCode(a)) ? ' (contract)' : ' (plain wallet)'}`;
  console.log(`  Settlement oracle ${c.oracle}`);
  console.log(`    owner    ${await tag(owner)}\n    arbiter  ${await tag(arbiter)}\n    treasury ${await tag(oTreasury)}\n    proposer ${await tag(proposer)}`);
  console.log(`  Fee controller treasury ${await tag(feeTreasury)}`);
  if (pending[0] !== zeroAddress) console.log(`    pending treasury ${pending[0]}, acceptable after ${new Date(Number(pending[1]) * 1000).toISOString()}`);
  const adminGas = Number(await client.getBalance({ address: admin })) / 1e18;
  console.log(`  Admin ${admin} gas balance: ${adminGas} USDC`);
  if (operator) console.log(`  Operator ${operator} gas balance: ${Number(await client.getBalance({ address: operator })) / 1e18} USDC`);
}

async function createSafe() {
  const owners = (arg('--owners') ?? '').split(',').filter(Boolean).map((o, i) => checkedAddress(o, `owner ${i + 1}`));
  const threshold = Number(arg('--threshold') ?? 2);
  const salt = BigInt(arg('--salt') ?? 0);
  if (new Set(owners.map((o) => o.toLowerCase())).size !== owners.length) fail('owners must be distinct');
  if (owners.length < 2) fail('a multisig needs at least 2 owners (3 recommended)');
  if (!Number.isInteger(threshold) || threshold < 2 || threshold > owners.length) fail(`threshold must be 2..${owners.length}`);
  if (owners.some((o) => o.toLowerCase() === admin.toLowerCase())) console.warn('WARNING: the hot admin key is one of the owners; use separate hardware wallets.');
  for (const [name, a] of [['Safe singleton', SAFE_L2_SINGLETON], ['Safe proxy factory', SAFE_PROXY_FACTORY], ['Safe fallback handler', SAFE_FALLBACK_HANDLER]] as const) {
    if (!(await hasCode(a))) fail(`${name} ${a} has no code on Arc mainnet`);
  }
  const initializer = encodeFunctionData({ abi: SAFE_ABI, functionName: 'setup', args: [owners, BigInt(threshold), zeroAddress, '0x', SAFE_FALLBACK_HANDLER, zeroAddress, 0n, zeroAddress] });
  const sim = await client.simulateContract({ account: admin, address: SAFE_PROXY_FACTORY, abi: SAFE_ABI, functionName: 'createProxyWithNonce', args: [SAFE_L2_SINGLETON, initializer, salt] })
    .catch((error) => fail(`Safe creation would revert: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`));
  const predicted = sim.result as Address;
  console.log(`Safe ${threshold}-of-${owners.length}, owners ${owners.join(', ')}, salt ${salt}`);
  console.log(`Safe address will be: ${predicted}`);
  if (await hasCode(predicted)) fail(`a contract already exists at ${predicted}; use another --salt or reuse it`);
  if (!broadcast || !wallet) return console.log('Dry run: nothing sent. Re-run with --broadcast to create it.');
  const hash = await wallet.writeContract({ address: SAFE_PROXY_FACTORY, abi: SAFE_ABI, functionName: 'createProxyWithNonce', args: [SAFE_L2_SINGLETON, initializer, salt], ...FEES });
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') fail(`Safe creation reverted (${hash})`);
  const [onChainOwners, onChainThreshold] = await Promise.all([
    client.readContract({ address: predicted, abi: SAFE_ABI, functionName: 'getOwners' }),
    client.readContract({ address: predicted, abi: SAFE_ABI, functionName: 'getThreshold' }),
  ]);
  console.log(`Created Safe ${predicted} (tx ${hash}): ${onChainThreshold}-of-${onChainOwners.length}`);
}

async function handover() {
  const safe = checkedAddress(arg('--safe'), '--safe');
  if (safe.toLowerCase() === admin.toLowerCase()) fail('--safe is the admin key itself');
  if (!(await hasCode(safe))) fail(`--safe ${safe} has no contract code on Arc mainnet; create the Safe first`);
  const [owners, threshold] = await Promise.all([
    client.readContract({ address: safe, abi: SAFE_ABI, functionName: 'getOwners' }).catch(() => fail(`${safe} does not answer getOwners(); is it a Safe?`)),
    client.readContract({ address: safe, abi: SAFE_ABI, functionName: 'getThreshold' }).catch(() => fail(`${safe} does not answer getThreshold(); is it a Safe?`)),
  ]);
  if (threshold < 2n) fail(`Safe threshold is ${threshold}; use at least 2`);
  for (const o of owners) if (COMPROMISED.includes(o.toLowerCase())) fail(`Safe owner ${o} is a compromised wallet`);
  console.log(`Handover from admin ${admin} to Safe ${safe} (${threshold}-of-${owners.length})`);
  console.log(broadcast ? 'BROADCAST: transactions will be sent.' : 'Dry run: every step is simulated from the admin; nothing is sent.');

  const c = await discover();
  // 1. Grant every admin role to the Safe (no loss of control if anything stops here).
  for (const contract of c.accessContracts) {
    for (const role of contract.roles) {
      if (await hasRole(contract.address, role.id, safe)) { console.log(`  [skip] ${contract.name} ${role.name}: Safe already has it`); continue; }
      if (!(await hasRole(contract.address, role.id, admin))) { console.log(`  [skip] ${contract.name} ${role.name}: admin does not hold it`); continue; }
      await run({ label: `${contract.name}: grant ${role.name} to Safe`, address: contract.address, abi: ACCESS_ABI, functionName: 'grantRole', args: [role.id, safe] });
    }
  }
  // 2. Fee treasury: propose the Safe while the admin still has FEE_ADMIN_ROLE. The Safe accepts later.
  const [feeTreasury, pending] = await Promise.all([
    client.readContract({ address: c.feeController, abi: FEE_ABI, functionName: 'treasury' }),
    client.readContract({ address: c.feeController, abi: FEE_ABI, functionName: 'pendingTreasury' }),
  ]);
  if (feeTreasury.toLowerCase() === safe.toLowerCase()) console.log('  [skip] Fee controller treasury is already the Safe');
  else if (pending[0].toLowerCase() === safe.toLowerCase()) console.log('  [skip] Fee controller: Safe is already the pending treasury');
  else await run({ label: 'Fee controller: proposeTreasury(Safe)', address: c.feeController, abi: FEE_ABI, functionName: 'proposeTreasury', args: [safe] });
  // 3. Settlement oracle: treasury, arbiter, then owner last.
  const owner = await client.readContract({ address: c.oracle, abi: ORACLE_ABI, functionName: 'owner' });
  if (owner.toLowerCase() === safe.toLowerCase()) {
    console.log('  [skip] Settlement oracle: Safe already owns it');
  } else if (owner.toLowerCase() !== admin.toLowerCase()) {
    fail(`settlement oracle owner is ${owner}, not the admin ${admin}`);
  } else {
    for (const fn of ['setTreasury', 'setArbiter', 'setOwner'] as const) {
      const getter = fn === 'setTreasury' ? 'treasury' : fn === 'setArbiter' ? 'arbiter' : 'owner';
      const current = await client.readContract({ address: c.oracle, abi: ORACLE_ABI, functionName: getter });
      if (current.toLowerCase() === safe.toLowerCase()) { console.log(`  [skip] Settlement oracle ${getter} is already the Safe`); continue; }
      await run({ label: `Settlement oracle: ${fn}(Safe)`, address: c.oracle, abi: ORACLE_ABI, functionName: fn, args: [safe] });
    }
  }
  // 4. Renounce from the hot key, only where the Safe now holds the role on chain. DEFAULT_ADMIN_ROLE last.
  for (const contract of c.accessContracts) {
    for (const role of contract.roles) {
      if (!(await hasRole(contract.address, role.id, admin))) continue;
      if (broadcast && !(await hasRole(contract.address, role.id, safe))) fail(`${contract.name} ${role.name}: Safe does not hold it on chain; not renouncing`);
      await run({ label: `${contract.name}: admin renounces ${role.name}`, address: contract.address, abi: ACCESS_ABI, functionName: 'renounceRole', args: [role.id, admin] });
    }
  }
  // 5. Operator roles stay with the operator. Drop the admin's copy only if the operator has its own.
  for (const role of c.operatorRoles) {
    if (!(await hasRole(factory, role.id, admin))) continue;
    if (!operator || !(await hasRole(factory, role.id, operator))) { console.log(`  [keep] Factory ${role.name} on admin: the operator does not hold it`); continue; }
    await run({ label: `Factory: admin renounces ${role.name} (operator keeps it)`, address: factory, abi: ACCESS_ABI, functionName: 'renounceRole', args: [role.id, admin] });
  }
  console.log(broadcast ? 'Done. Run --verify --safe <Safe> to confirm.' : 'Dry run complete. Review, then re-run with --broadcast.');
  console.log('Still to do from the Safe itself: call acceptTreasury() on the fee controller once its delay has passed.');
}

if (process.argv.includes('--verify')) await verify(arg('--safe') ? checkedAddress(arg('--safe'), '--safe') : undefined);
else if (process.argv.includes('--create-safe')) await createSafe();
else if (process.argv.includes('--handover')) await handover();
else fail('choose one of --verify, --create-safe or --handover (see the header of this file)');
