import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ReportBody from '@/app/probex-console-internal/report/ReportBody';
import { buildIntentReport, type ReportInput } from '@/lib/x-intents-report';

const MKT = '0x8aEd6937c3902E7C50D3C87331EF42D0B4E73844';
const AMM = '0x4a3135d3017531b8652c9def7de876c69009c32b';
const base: ReportInput = {
  chainId: 5042002, testnet: true, windowDays: 30, generatedAt: '2026-12-14T00:00:00.000Z',
  intents: [{ id: 'a', status: 'published', category: 'ECONOMICS', question: 'Will the Fed cut?',
    createdAt: '2026-12-10T00:00:00.000Z', decidedAt: '2026-12-10T02:00:00.000Z', edited: false, publishedMarketId: '0xaa', error: null }],
  runs: [], markets: [{ marketId: '0xaa', marketAddress: MKT, ammAddress: AMM, yesTokenAddress: '0xa1', marketState: 'OPEN', oracleState: 'NONE', outcome: null }],
  swaps: [], routerTrades: null, indexUpdatedAt: '2026-12-07T14:19:08.632Z', spend: null,
};
const html = (input: ReportInput) => renderToStaticMarkup(React.createElement(ReportBody, { report: buildIntentReport(input) }));

describe('ReportBody', () => {
  it('counts pool trades and says volume and traders are not recorded while the router is not indexed', () => {
    const out = html({ ...base, swaps: [{ eventName: 'Swap', contractAddress: AMM, payload: { tokenIn: '0xa1' } }] });
    expect(out).toContain('Will the Fed cut?');
    expect(out).toContain('the index holds no router buys or sells on this network yet');
    expect(out).toContain('not recorded');
    expect(out).toContain('Index last updated: 2026-12-07 14:19 UTC');
    expect(out).toContain('States come from the market index, last updated 2026-12-07 14:19 UTC');
    expect(out).toContain('Arc testnet (chain 5042002) only');
  });

  it('shows USDC volume when router trades are indexed', () => {
    const out = html({ ...base, routerTrades: [{ eventName: 'Bought', contractAddress: '0xr', payload: { market: MKT, payer: '0x1', yes: true, usdcIn: '2000000' } }] });
    expect(out).toContain('2.00');
    expect(out).toContain('collateral and starting liquidity are not counted');
  });

  it('says spend is unknown when the ledger is missing and lists what is not measured', () => {
    const out = html(base);
    expect(out).toContain('The usage ledger (migration 017) is not applied');
    expect(out).toContain('Market detail views');
    expect(out).toContain('Coming Soon interest');
    expect(out).toContain('USDC volume and unique traders');
  });
});

describe('ReportBody pipeline and cost funnel (independent audit, phases 9 and 11)', () => {
  it('shows the last scan, the research states, overdue drafts and the funnel', () => {
    const out = html({
      ...base,
      runs: [{ id: 'run-7', startedAt: '2026-12-13T20:00:00.000Z', finishedAt: '2026-12-13T20:04:00.000Z', drafted: 2, grokCalls: 5, rejected: [], errors: [] }],
      intents: [...base.intents, { id: 'w1', status: 'draft', category: 'ECONOMICS', question: 'Q?', createdAt: '2026-12-13T20:03:00.000Z',
        decidedAt: null, edited: false, publishedMarketId: null, error: null, scanRunId: 'run-7', research: null }],
    });
    expect(out).toContain('Last scan');
    expect(out).toContain('run-7');
    expect(out).toContain('Last enrich pass');
    expect(out).toContain('none yet');
    expect(out).toContain('Research: not started');
    expect(out).toMatch(/Overdue \(scan finished over an hour ago, not researched\).*1: w1/);
    expect(out).toContain('Cost funnel');
    expect(out).toContain('Per traded market');
  });
});
