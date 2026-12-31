import { forecastDatabase, NO_DATABASE } from '@/lib/exchange/database';
import { buildNetwork } from '@/lib/network-selection';
import { getNetwork, type NetworkId } from '@/lib/networks';
import { networkEnv } from '@/lib/networks-server';
import type { ActionHandler } from './action-types';

/**
 * The draft queues, the market jobs and the settlement code still read the build network's chain and its single
 * database (DATABASE_URL). The console can switch networks, so before it shows or changes a queue it checks that both
 * mean the same thing. Returns the reason they do not, or null.
 */
export function queueMismatch(network: NetworkId): string | null {
  const name = getNetwork(network).name;
  if (network !== buildNetwork()) return `This deployment runs ${getNetwork(buildNetwork()).name}. Queues and actions for ${name} are not available here.`;
  const single = (process.env.DATABASE_URL || process.env.POSTGRES_URL)?.trim();
  if (!single || networkEnv('DATABASE_URL', network) !== single) {
    return `The ${name} database is not the one the market jobs use, so queues and actions are off.`;
  }
  return null;
}

/** Why no action may be confirmed or run on this network right now, or null. Nothing signs before launch. */
export function actionsRefusal(network: NetworkId): string | null {
  const config = getNetwork(network);
  // The exchange has no queue and no market job. Its few actions need only the database they write to.
  const mismatch = config.source === 'exchange' ? forecastDatabase() ? null : NO_DATABASE : queueMismatch(network);
  if (mismatch) return mismatch;
  return config.status === 'prelaunch' ? `${config.name} is in prelaunch; console actions are off` : null;
}

/** Why this action is not one for the markets of this network, or null. */
export function wrongNetwork(network: NetworkId, handler: Pick<ActionHandler, 'exchange'>): string | null {
  const { source, name } = getNetwork(network);
  return (source === 'exchange') === Boolean(handler.exchange) ? null : `This action is not for the markets of ${name}`;
}
