import type { CatchUpReport } from '@/lib/market-indexer';

/** Rounds in a row that may pass with nothing but waiting for the RPC's request limit. One round takes about 40 seconds. */
const LIMITED_ROUNDS = 6;

/** The owner console's "Update site": repeats `round` until the site is up to date. Throws with the reason when it cannot finish. */
export async function updateSite(round: () => Promise<CatchUpReport>, say: (message: string) => void): Promise<void> {
  let left = Infinity;
  let limited = 0;
  for (;;) {
    const sync = await round();
    if (sync.error) throw new Error(sync.error);
    if (sync.complete) return;
    if (sync.blocksLeft !== null && sync.blocksLeft < left) {
      left = sync.blocksLeft;
      limited = 0;
      say(`${left.toLocaleString('en-US')} blocks left. Keep this page open.`);
    } else if (!sync.throttled) {
      throw new Error('It made no progress. Try again in a few minutes.');
    } else if (++limited === LIMITED_ROUNDS) {
      throw new Error('The Arc connection keeps refusing because of its request limit. Try again in a few minutes.');
    } else {
      say('Arc is limiting requests, so this is waiting. Keep this page open.');
    }
  }
}
