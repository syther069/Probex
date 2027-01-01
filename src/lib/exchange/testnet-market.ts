import { loadMarketContext } from '@/lib/market-context';

/** What the exchange server needs to make a market of it (mainnet/server/src/desk.rs, `CopyFrom`). */
export type TestnetMarket = { category: string; question: string; rule: string; ifUnclear: string; sourceName: string; sourceUrl: string; tradingEnds: number | null; closeTime: number };

const ID = /^0x[0-9a-fA-F]{64}$/;
/** The id in a link such as https://theprobex.xyz/market/0x…?network=testnet, or the id itself. The host does not matter: nothing is fetched from it. */
export function idInLink(link: unknown): string | 'no_link' | 'mainnet_link' {
  if (typeof link !== 'string' || link.length > 2_000) return 'no_link';
  const value = link.trim();
  if (ID.test(value)) return value.toLowerCase();
  if (!URL.canParse(value)) return 'no_link';
  const url = new URL(value);
  const id = /^\/market\/([^/]+)\/?$/.exec(url.pathname)?.[1] ?? '';
  if (!ID.test(id)) return 'no_link';
  return url.searchParams.get('network') === 'mainnet' ? 'mainnet_link' : id.toLowerCase();
}

/** The words and times of a testnet market, from the testnet database. What it does not have stays empty; nothing is made up. */
export async function testnetMarket(link: unknown): Promise<{ market: TestnetMarket } | { error: 'no_link' | 'mainnet_link' | 'not_on_testnet' | 'testnet_unavailable' }> {
  const id = idInLink(link);
  if (id === 'no_link' || id === 'mainnet_link') return { error: id };
  try {
    const m = await loadMarketContext(id);
    if (!m) return { error: 'not_on_testnet' };
    return { market: {
      category: m.category, question: m.question, rule: m.rules ?? '', ifUnclear: m.ifUnclear ?? '', sourceName: m.sourceName ?? '', sourceUrl: m.sourceUrl ?? '', tradingEnds: m.tradingCutoff, closeTime: m.closesAt,
    } };
  } catch (error) {
    console.error('Testnet market for the console:', error instanceof Error ? error.name : 'unknown');
    return { error: 'testnet_unavailable' };
  }
}
