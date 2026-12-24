import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { v2IndexSyncIds } from '@/lib/v2-indexer-helpers';

/** What each indexer reads: contracts, cursor, database. */
const targets = () => readFileSync(join(process.cwd(), 'src', 'lib', 'market-index-targets.ts'), 'utf8');
/** The body shared by index-v2_1 and index-v3. */
const shared = () => readFileSync(join(process.cwd(), 'src', 'lib', 'market-indexer.ts'), 'utf8');
const route = (name: string) => readFileSync(join(process.cwd(), 'src', 'app', 'api', 'cron', name, 'route.ts'), 'utf8');

describe('V2 and V2.1 indexers share the tables, with one cursor each', () => {
  it('keeps the existing V2 cursor ids and adds arc-v2.1:<chain> and arc-v3:<chain>', () => {
    expect(v2IndexSyncIds(5042002n)).toEqual({ v2: 'arc-v2', v2_1: 'arc-v2.1:5042002', v3: 'arc-v3:5042002' });
    expect(v2IndexSyncIds(5042n)).toEqual({ v2: 'arc-v2:5042', v2_1: 'arc-v2.1:5042', v3: 'arc-v3:5042' });
  });

  it('index-v2 skips V2.1 markets (works before migration 013 adds the column) and rewinds the V2.1 cursor on a reset', () => {
    const v2 = route('index-v2');
    expect(v2).toContain("(to_jsonb(markets_v2.*) ->> 'trading_cutoff') is null");
    expect(v2).toContain('where id = ${otherSyncId}');
    expect(v2).toContain("'MarketCreatedV2'");
  });

  it('index-v2_1 indexes only V2.1 markets from the V2.1 factory, stores cutoff and early close, and rewinds the V2 cursor', () => {
    const v21 = targets();
    expect(v21).toContain("createdEvent: 'MarketCreatedV2_1'");
    expect(v21).toContain("from '@/lib/contracts-v2_1'");
    expect(v21).toContain('otherSyncIds: [v2]');
    expect(shared()).toContain("(to_jsonb(markets_v2.*) ->> 'trading_cutoff') is not null");
    expect(shared()).toContain('trading_cutoff, closed_early_at');
    expect(shared()).toContain('where id = ${otherSyncId}');
  });

  it('both indexers advance their cursor by compare-and-set and roll back the batch if it moved (review I6)', () => {
    for (const src of [route('index-v2'), shared()]) {
      expect(src).toContain('and last_block = ${savedBlock}');
      // No rows advanced raises inside the transaction (division by zero), so nothing in the batch commits.
      expect(src).toContain('select 1 / (select count(*)::int from advanced) as advanced');
    }
  });

  it('settle-v2 counts only venue sources as mirrored markets (review M9)', () => {
    const store = readFileSync(join(process.cwd(), 'src', 'lib', 'v2-settlement-store.ts'), 'utf8');
    expect(store).not.toContain("(m.analysis_json ->> 'source') is not null");
    expect(store).toContain("(m.analysis_json ->> 'source') in ('polymarket', 'kalshi', 'manifold')");
  });

  it('a venue trading halt must hold for an hour before maintain-v2 closes a mirror early (review I3)', () => {
    const maintain = route('maintain-v2');
    expect(maintain).toContain("(source_outcome_evidence ->> '_tradingHaltSince')::timestamptz <= now() - interval '1 hour'");
    const store = readFileSync(join(process.cwd(), 'src', 'lib', 'markets', 'externalSettlement.ts'), 'utf8');
    expect(store).toContain("coalesce(source_outcome_evidence -> '_tradingHaltSince', to_jsonb(now()))");
  });
});
