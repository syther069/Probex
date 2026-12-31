import { useQuery } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

/** The server renders pages for everybody in one process. What one page put into the query cache must not come back in the next. */
vi.mock('@/lib/account/AccountProvider', () => ({ AccountProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('@/components/profile/ProfileSignIn', () => ({ default: () => null }));
import { Web3ProviderClient } from '@/components/layout/Web3ProviderClient';
import { pageQueryClient } from '@/lib/wallet-config';

function Traded({ now }: { now: string }) {
  const { data } = useQuery({ queryKey: ['market'], queryFn: async () => now, initialData: now });
  return <b>{data}</b>;
}
const page = (now: string) => renderToStaticMarkup(<Web3ProviderClient><Traded now={now} /></Web3ProviderClient>);
afterEach(() => vi.unstubAllGlobals());

it('every page of the server starts with its own numbers', () => {
  expect(page('0.00')).toContain('<b>0.00</b>');
  expect(page('10.00')).toContain('<b>10.00</b>');
});
it('the browser keeps one cache for all its pages', () => {
  vi.stubGlobal('window', {});
  expect(pageQueryClient()).toBe(pageQueryClient());
});
