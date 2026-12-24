import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const portal = vi.hoisted(() => ({ targets: [] as unknown[] }));

vi.mock('react-dom', async (original) => ({
  ...(await original<typeof import('react-dom')>()),
  createPortal: (node: unknown, target: unknown) => {
    portal.targets.push(target);
    return node;
  },
}));
vi.mock('@/hooks/useWallet', () => ({ useWallet: () => ({ connect: vi.fn(), connectors: [] }) }));

import WalletModal from '@/components/wallet/WalletModal';

const body = {};

beforeEach(() => {
  portal.targets.length = 0;
  vi.stubGlobal('document', { body, activeElement: null });
});
afterEach(() => vi.unstubAllGlobals());

describe('WalletModal', () => {
  it('opens in the page body, so the blurred top bar cannot trap and cut it off', () => {
    const html = renderToStaticMarkup(<WalletModal isOpen onClose={() => {}} />);
    expect(html).toContain('Connect Wallet');
    expect(portal.targets).toEqual([body]);
  });

  it('renders nothing while closed', () => {
    expect(renderToStaticMarkup(<WalletModal isOpen={false} onClose={() => {}} />)).toBe('');
    expect(portal.targets).toEqual([]);
  });
});
