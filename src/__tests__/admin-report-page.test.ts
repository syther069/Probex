import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ loadReportInput: vi.fn(), session: vi.fn() }));
vi.mock('@/lib/x-intents-report-store', () => ({ loadReportInput: h.loadReportInput }));
vi.mock('@/lib/admin/guard', () => ({ requireAdminSession: h.session }));

import ReportPage from '@/app/probex-console-internal/report/page';

const DB = 'postgres://testnet.example/db';
const EMPTY = { chainId: 5042002, testnet: true, windowDays: 30, generatedAt: '2026-12-14T00:00:00.000Z', intents: [], runs: [], markets: [], swaps: [], routerTrades: null, indexUpdatedAt: null, spend: null };
const html = async (search: Record<string, string> = {}) =>
  renderToStaticMarkup(await ReportPage({ searchParams: Promise.resolve({ net: 'testnet', ...search }) }) as ReactElement).replace(/<!-- -->/g, '');

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_ARC_NETWORK', 'testnet');
  vi.stubEnv('DATABASE_URL', DB);
  vi.stubEnv('DATABASE_URL_TESTNET', '');
  h.session.mockReset().mockResolvedValue({ config: { slug: 'console' } });
  h.loadReportInput.mockReset().mockImplementation(async (chainId: number, testnet: boolean, windowDays: number) => ({ ...EMPTY, chainId, testnet, windowDays }));
});
afterEach(() => vi.unstubAllEnvs());

describe('console X Intents report', () => {
  it('reads nothing without a session', async () => {
    h.session.mockRejectedValue(new Error('NEXT_NOT_FOUND'));
    await expect(html()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(h.loadReportInput).not.toHaveBeenCalled();
  });

  it('reports the last 30 days by default and accepts 7 or 90 only', async () => {
    for (const [days, window] of [[undefined, 30], ['7', 7], ['90', 90], ['100000', 30]] as const) {
      expect(await html(days ? { days } : {})).toContain(`the last ${window} days`);
    }
  });

  it('says it is unavailable without database detail when a read fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.loadReportInput.mockRejectedValue(new Error('relation "secret_table" does not exist'));
    const out = await html();
    expect(out).toContain('unavailable right now');
    expect(out).not.toContain('secret_table');
    log.mockRestore();
  });

  it('is off when the network has another database than the jobs use', async () => {
    vi.stubEnv('DATABASE_URL_TESTNET', 'postgres://other.example/db');
    expect(await html()).toContain('not the one the market jobs use');
    expect(h.loadReportInput).not.toHaveBeenCalled();
  });
});
