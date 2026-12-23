import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { ActionList, type ListedAction } from '@/app/probex-console-internal/ActionList';

const action = (over: Partial<ListedAction>): ListedAction => ({
  id: '22222222-2222-4222-8222-222222222222', kind: 'intent.approve', payload: {}, actor: 'pk', status: 'scheduled', message: null, txHash: null,
  createdAt: '2026-12-20T10:00:00.000Z', runAfter: '2026-12-20T10:10:00.000Z', finishedAt: null, waitMs: 0, ...over,
});
const html = (over: Partial<ListedAction>) => renderToStaticMarkup(<ActionList base="/c" network="mainnet" actions={[action(over)]} />);

describe('the action list', () => {
  it('offers Run now only when the wait is over, and Cancel until the action starts', () => {
    expect(html({ waitMs: 60_000 })).toMatch(/Waiting until .*Cancel/);
    expect(html({ waitMs: 60_000 })).not.toContain('Run now');
    expect(html({ waitMs: 0 })).toMatch(/Ready to run.*Run now.*Cancel/);
  });
  it('offers neither once the action started, finished or was cancelled', () => {
    for (const status of ['running', 'done', 'failed', 'unknown', 'cancelled'] as const) expect(html({ status, waitMs: -1 })).not.toMatch(/Run now|<button/);
  });
});
