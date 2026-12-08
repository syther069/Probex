/**
 * Re-run the AI forecast for one or more markets.
 *
 *   npx tsx scripts/regenerate-event-forecast.mts --market 0xabc... [--market 0xdef...]
 *       DRY RUN (default). Reads only. For each market prints how many non-baseline ai_signals rows exist and what
 *       references them (sources, scores, on-chain anchor leaves, later signals). Changes nothing, calls no model.
 *
 *   npx tsx scripts/regenerate-event-forecast.mts --market 0xabc... --apply --yes
 *       LIVE DATABASE WRITE AND PAID MODEL CALLS: only with the owner's OK. Deletes the non-baseline signals of the
 *       given markets (with their sources and pending scores) in ONE transaction, then runs generateMarketSignals
 *       (one evidence search plus the agents). Refuses a market whose signals are anchored on chain, already
 *       scored, referenced by other signals, or not on the active chain. Baseline signals are never deleted.
 *       Needs ENABLE_EVENT_FORECASTS=true. Env values are never printed.
 */
import nextEnv from '@next/env';

nextEnv.loadEnvConfig(process.cwd(), true);

function fail(message: string): never {
  console.error(`STOP: ${message}`);
  process.exit(1);
}

const args = process.argv.slice(2);
const markets: string[] = [];
for (let i = 0; i < args.length; i++) if (args[i] === '--market') {
  const id = args[++i];
  if (!id || id.startsWith('--')) fail('--market needs a market id');
  markets.push(id);
}
if (markets.length === 0) fail('give at least one --market <id>');
const apply = args.includes('--apply');
if (apply && !args.includes('--yes')) fail('--apply deletes rows and makes paid model calls; add --yes once the owner has approved');
if (apply && process.env.ENABLE_EVENT_FORECASTS !== 'true') fail('ENABLE_EVENT_FORECASTS must be true to regenerate');

// Imported after the env is loaded: chain and provider settings are read from it.
const { getSql } = await import('../src/lib/db.ts');
const { planRegeneration, deleteSignalsForMarkets } = await import('../src/lib/signal-intelligence/regenerate.ts');

const sql = getSql();
const plans = await planRegeneration(sql, [...new Set(markets)]);
for (const p of plans) {
  console.log(`${p.marketId}
  non-baseline signals: ${p.signals} (sources ${p.sources}, pending scores ${p.scoresPending}, resolved scores ${p.scoresResolved})
  baseline signals kept: ${p.baselines}
  on-chain anchor leaves: ${p.anchorLeaves}; signals pointing at these: ${p.referencedByOthers}
  job: ${p.job ?? 'none'}; on active chain: ${p.onActiveChain}
  ${p.blockers.length ? `REFUSED: ${p.blockers.join('; ')}` : 'can be regenerated'}`);
}
if (!apply) {
  console.log('\nDry run only. Nothing was changed.');
  process.exit(0);
}
if (plans.some((p) => p.blockers.length)) fail('at least one market is refused; nothing was changed');

await deleteSignalsForMarkets(sql, plans.map((p) => p.marketId));
console.log('Deleted the old non-baseline signals.');
const { generateMarketSignals } = await import('../src/lib/signal-intelligence/generation.ts');
for (const p of plans) {
  try {
    console.log(p.marketId, JSON.stringify(await generateMarketSignals(p.marketId)));
  } catch (error) {
    console.error(p.marketId, 'generation failed:', error instanceof Error ? error.message : 'unknown error');
    process.exitCode = 1;
  }
}
