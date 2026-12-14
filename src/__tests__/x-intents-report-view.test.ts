import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ReportBody from '@/app/ops/intents/report/ReportBody';
import { buildIntentReport, type ReportInput } from '@/lib/x-intents-report';

const MKT = '0x8aEd6937c3902E7C50D3C87331EF42D0B4E73844';
const base: ReportInput = {
  chainId: 5042002, testnet: true, windowDays: 30, generatedAt: '2026-12-14T00:00:00.000Z',
  intents: [{ id: 'a', status: 'published', category: 'ECONOMICS', kind: 'event', grp: 'world', question: 'Will the Fed cut?',
    createdAt: '2026-12-10T00:00:00.000Z', decidedAt: '2026-12-10T02:00:00.000Z', edited: false, qualityDecision: null, publishedMarketId: '0xaa', error: null }],
  runs: [], markets: [{ marketId: '0xaa', marketAddress: MKT, marketState: 'OPEN', oracleState: 'NONE', outcome: null }],
  trades: null, indexUpdatedAt: '2026-12-07T14:19:08.632Z', spend: null,
};
const html = (input: ReportInput) => renderToStaticMarkup(React.createElement(ReportBody, { report: buildIntentReport(input) }));

describe('ReportBody', () => {
  it('says trading is not measured, with the index time, instead of showing zero trades', () => {
    const out = html(base);
    expect(out).toContain('Not measured: the event index holds no buy or sell events');
    expect(out).toContain('2026-12-07 14:19 UTC');
    expect(out).not.toContain('No trades');
    expect(out).toContain('States come from the market index, last updated 2026-12-07 14:19 UTC');
    expect(out).toContain('Arc testnet (chain 5042002)');
  });

  it('shows per-market trading when trades are indexed', () => {
    const out = html({ ...base, trades: [{ eventName: 'Bought', payload: { market: MKT, payer: '0x1', yes: true, usdcIn: '2000000' } }] });
    expect(out).toContain('Will the Fed cut?');
    expect(out).toContain('2.00');
    expect(out).toContain('Collateral, starting liquidity and direct pool swaps');
  });

  it('says spend is unknown when the ledger is missing and lists what is not measured', () => {
    const out = html(base);
    expect(out).toContain('The usage ledger (migration 017) is not applied');
    expect(out).toContain('Market detail views');
    expect(out).toContain('Coming Soon interest');
  });
});
