/**
 * What anybody may see of a profile. This is the only place that makes it, and it copies the parts that are switched on, one by
 * one: a hidden part is not in the answer at all. Private, never created and "cannot be read just now" are all the same null,
 * so nobody can tell them apart. Server only.
 */
import { ARCSIGNAL_V2_1_ENABLED } from './contracts-v2_1';
import type { MarketScope } from './market-scope';
import { readPublicFields, type PublicFields } from './profile-store';
import type { PortfolioPosition } from './v2_1-portfolio';
import { loadWalletPortfolio, type WalletHistoryEntry, type WalletPortfolio } from './wallet-portfolio';

export type PublicProfile = {
  about?: { username: string | null; bio: string; avatarUrl: string | null };
  links?: { xHandle: string | null; discordName: string | null };
  positions: boolean;
  history: boolean;
};

export function publicProfileOf(fields: PublicFields | null): PublicProfile | null {
  if (!fields) return null;
  const { visibility: show, username, bio, avatarUrl, xHandle, discordName } = fields;
  const about = show.profile && (username || bio || avatarUrl) ? { username, bio, avatarUrl } : null;
  const links = show.links && (xHandle || discordName) ? { xHandle, discordName } : null;
  if (!about && !links && !show.positions && !show.history) return null;
  return { ...(about && { about }), ...(links && { links }), positions: show.positions, history: show.history };
}

export const loadPublicProfile = (address: string): Promise<PublicProfile | null> => readPublicFields(address).then(publicProfileOf, () => null);

type Shown = Pick<PublicProfile, 'positions' | 'history'>;
export type PublicRecord = { positions?: PortfolioPosition[]; history?: WalletHistoryEntry[] };

/** Shares are still held in these, so with positions hidden the history leaves them out: they would give the positions away. */
const HELD = new Set<WalletHistoryEntry['status']>(['open', 'waiting', 'won', 'refund']);

export function publicRecordOf({ positions, history }: Pick<WalletPortfolio, 'positions' | 'history'>, show: Shown): PublicRecord {
  return {
    ...(show.positions && { positions }),
    ...(show.history && { history: show.positions ? history : history.filter((entry) => !HELD.has(entry.status)) }),
  };
}

/** The wallet's record as its owner shows it. Null when none of it is shown; then the wallet is not even read. */
export async function loadPublicRecord(scope: MarketScope, address: string, show: Shown): Promise<PublicRecord | 'unavailable' | null> {
  if (!show.positions && !show.history) return null;
  if (scope.version !== 'v2_1' || !ARCSIGNAL_V2_1_ENABLED) return 'unavailable';
  try {
    return publicRecordOf(await loadWalletPortfolio(scope, address), show);
  } catch (error) {
    console.error('Public record unavailable:', error instanceof Error ? error.name : 'unknown');
    return 'unavailable';
  }
}
