/**
 * Tag every markets_index row with the chain it belongs to (rebuild plan Phase 1 task 3).
 *
 *   npx tsx scripts/backfill-market-chains.mts
 *       Read-only (dry run). Reads markets_index, checks each market on Arc mainnet and Arc testnet, and writes a
 *       report to artifacts/backfill-market-chains-report.json (git-ignored). Changes nothing.
 *
 *   npx tsx scripts/backfill-market-chains.mts --apply --yes
 *       Writes chain_id and contract_address for rows with exactly one match. Ambiguous and unmatched rows are left
 *       untouched and listed. Needs migration 010 applied. LIVE DATABASE WRITE: only with the owner's OK.
 *
 * V1 rows: the market id must exist in that chain's V1 contract (getAllMarketIds) with the same question
 * (getMarket). V2 rows: the stored contract_address must have code on that chain. Uses classifyMarketRow from
 * src/lib/market-chain-backfill.ts, which never guesses. The database URL is never printed.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createPublicClient, http, parseAbi, type Address } from 'viem';
import { classifyMarketRow, type ChainPresence, type Classification } from '../src/lib/market-chain-backfill.ts';
import { openDatabase } from '../src/lib/open-database.ts';

for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);

function fail(message: string): never {
  console.error(`STOP: ${message}`);
  process.exit(1);
}

const CHAINS = [
  { chainId: 5042, name: 'mainnet', rpc: 'https://rpc.mainnet.arc.io', v1: ['0x0b2ffef100152f94a7924830056b05dc60d88c4d'] },
  { chainId: 5042002, name: 'testnet', rpc: 'https://rpc.testnet.arc.io', v1: ['0x4f33115a18fe6a181be98610ddde3fab71efabed', '0xcb4428f8b688f3993ad29333807e5dbb6ee0defe'] },
] as const;
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11' as Address;
const V1_ABI = parseAbi([
  'function getAllMarketIds() view returns (string[])',
  'function getMarket(string marketId) view returns ((string marketId, string category, string question, string analysisJson, uint256 resolutionTime, uint256 followPool, uint256 fadePool, bool resolved, uint8 outcome))',
]);
const REPORT = 'artifacts/backfill-market-chains-report.json';

const apply = process.argv.includes('--apply');
if (apply && !process.argv.includes('--yes')) fail('--apply writes to the live database; add --yes once the owner has approved');
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (!url) fail('DATABASE_URL is not set');
const sql = openDatabase(url, 'live');

type Row = { market_id: string; question: string; protocol_version: number; contract_address: string | null };
const rows = await sql`select market_id, question, protocol_version, contract_address from markets_index order by market_id` as Row[];
console.log(`markets_index rows: ${rows.length}`);

// Per chain and V1 contract: the set of market ids, and the on-chain question for ids we have rows for.
const presence = new Map<string, ChainPresence[]>();
const add = (marketId: string, p: ChainPresence) => presence.set(marketId, [...(presence.get(marketId) ?? []), p]);
const v1Rows = rows.filter((r) => Number(r.protocol_version) !== 2);
const v2Rows = rows.filter((r) => Number(r.protocol_version) === 2);

for (const chain of CHAINS) {
  const client = createPublicClient({ transport: http(chain.rpc, { retryCount: 3, retryDelay: 1000 }) });
  const actual = await client.getChainId();
  if (actual !== chain.chainId) fail(`${chain.rpc} is chain ${actual}, expected ${chain.chainId}`);
  for (const contract of chain.v1) {
    const ids = new Set(await client.readContract({ address: contract as Address, abi: V1_ABI, functionName: 'getAllMarketIds' }));
    const wanted = v1Rows.filter((r) => ids.has(r.market_id));
    console.log(`  ${chain.name} V1 ${contract}: ${ids.size} markets on chain, ${wanted.length} of our rows present`);
    for (let i = 0; i < wanted.length; i += 100) {
      const batch = wanted.slice(i, i + 100);
      const results = await client.multicall({
        multicallAddress: MULTICALL3, allowFailure: true,
        contracts: batch.map((r) => ({ address: contract as Address, abi: V1_ABI, functionName: 'getMarket' as const, args: [r.market_id] as const })),
      });
      batch.forEach((r, j) => {
        const res = results[j];
        const market = res.status === 'success' ? (res.result as { marketId: string; question: string }) : null;
        add(r.market_id, { chainId: chain.chainId, contract, found: Boolean(market?.marketId), question: market?.question ?? '' });
      });
    }
    for (const r of v1Rows) if (!ids.has(r.market_id)) add(r.market_id, { chainId: chain.chainId, contract, found: false });
  }
  for (const r of v2Rows) {
    const address = r.contract_address as Address | null;
    const code = address ? await client.getCode({ address }).catch(() => undefined) : undefined;
    add(r.market_id, { chainId: chain.chainId, contract: address ?? '', found: Boolean(code && code !== '0x') });
  }
}

const results: { marketId: string; protocolVersion: number; result: Classification }[] = rows.map((r) => ({
  marketId: r.market_id, protocolVersion: Number(r.protocol_version), result: classifyMarketRow(r, presence.get(r.market_id) ?? []),
}));
const count = (pred: (c: Classification) => boolean) => results.filter((r) => pred(r.result)).length;
const summary = {
  rows: rows.length,
  mainnet: count((c) => c.kind === 'assigned' && c.chainId === 5042),
  testnet: count((c) => c.kind === 'assigned' && c.chainId === 5042002),
  ambiguous: count((c) => c.kind === 'ambiguous'),
  unmatched: count((c) => c.kind === 'unmatched'),
};
console.log('Summary:', JSON.stringify(summary));
const problems = results.filter((r) => r.result.kind !== 'assigned');
for (const p of problems.slice(0, 20)) console.log(`  ${p.result.kind}: ${p.marketId} (v${p.protocolVersion})`);
if (problems.length > 20) console.log(`  … and ${problems.length - 20} more in ${REPORT}`);
const mainnetRows = results.filter((r) => r.result.kind === 'assigned' && r.result.chainId === 5042);
for (const m of mainnetRows) console.log(`  mainnet: ${m.marketId}`);
mkdirSync('artifacts', { recursive: true });
writeFileSync(REPORT, `${JSON.stringify({ generatedAt: new Date().toISOString(), summary, results }, null, 2)}\n`);
console.log(`Report: ${REPORT}`);

if (!apply) {
  console.log('Dry run: nothing written. To apply (owner OK, after migration 010): npx tsx scripts/backfill-market-chains.mts --apply --yes');
  process.exit(0);
}

const hasColumn = await sql`select 1 from information_schema.columns where table_name = 'markets_index' and column_name = 'chain_id'`;
if (hasColumn.length === 0) fail('markets_index.chain_id does not exist; apply migration 010 first');
const assigned = results.filter((r): r is typeof r & { result: { kind: 'assigned'; chainId: number; contract: string } } => r.result.kind === 'assigned');
await sql.transaction(assigned.map((r) => sql`
  update markets_index set chain_id = ${r.result.chainId}, contract_address = ${r.result.contract.toLowerCase()}
  where market_id = ${r.marketId}`));
console.log(`APPLIED: chain_id and contract_address set on ${assigned.length} rows; ${problems.length} left untouched.`);
