import { describe, expect, it, vi } from 'vitest';

vi.mock('../app/profile/ProfileClient', () => ({ default: () => null }));
vi.mock('@/lib/contracts', () => ({
  ARCSIGNAL_ADDRESS: '0x0000000000000000000000000000000000000000',
  arcChain: { name: 'Arc Testnet', blockExplorers: { default: { url: 'https://explorer.testnet.arc.io' } } },
  publicClient: { getTransactionReceipt: vi.fn(async () => null) },
}));

import PublicProfilePage from '@/app/profile/[address]/page';
import TransactionPage from '@/app/transaction/[hash]/page';

async function digestOf(run: () => Promise<unknown>) {
  try { await run(); return ''; } catch (error) { return String((error as { digest?: string }).digest ?? error); }
}

describe('malformed addresses get a real 404', () => {
  it('rejects a profile address that is not an EVM address', async () => {
    expect(await digestOf(() => PublicProfilePage({ params: Promise.resolve({ address: 'not-an-address' }) }))).toContain('404');
  });

  it('renders a well-formed profile address', async () => {
    const address = '0x00000000000000000000000000000000000000a1';
    expect(await digestOf(() => PublicProfilePage({ params: Promise.resolve({ address }) }))).toBe('');
  });

  it('rejects a transaction hash that is not 32 bytes of hex', async () => {
    expect(await digestOf(() => TransactionPage({ params: Promise.resolve({ hash: '0x123' }) }))).toContain('404');
  });

  it('keeps a well-formed hash that is not indexed yet, so a just-sent trade can be refreshed', async () => {
    const hash = `0x${'ab'.repeat(32)}`;
    expect(await digestOf(() => TransactionPage({ params: Promise.resolve({ hash }) }))).toBe('');
  });
});
