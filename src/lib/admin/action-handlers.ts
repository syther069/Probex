import type { ActionHandler } from './action-types';
import { CHAIN_HANDLERS } from './chain-actions';
import { LISTING_HANDLERS } from './listing-actions';
import { QUEUE_HANDLERS } from './queue-actions';

/** Every action the console can take. Anything not listed here is refused. */
export const ACTION_HANDLERS: Record<string, ActionHandler> = { ...QUEUE_HANDLERS, ...LISTING_HANDLERS, ...CHAIN_HANDLERS };
