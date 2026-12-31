import type { NetworkId } from '@/lib/networks';

/** An action that was refused before anything changed. `status` is the HTTP answer; the message is shown to the owner. */
export class ActionRefused extends Error {
  constructor(message: string, readonly status: 400 | 409 | 503 = 409, readonly extra: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ActionRefused';
  }
}

export type Payload = Record<string, unknown>;
export type RunOutcome = { status: 'done' | 'failed' | 'unknown'; message: string };

/**
 * One kind of console action. `prepare` turns what the owner asked for into the exact payload the passkey signs, built
 * from server and chain state, never copied from the browser. `run` does every check again, because the world can change
 * during the wait, and refuses (throws ActionRefused) when the payload no longer matches.
 */
export type ActionHandler = {
  /** Publishes and proposals wait 10 minutes on mainnet. */
  waits: boolean;
  /** For a network whose markets are on the exchange. Every other action is for markets with their own contracts. */
  exchange?: true;
  prepare(network: NetworkId, input: Payload): Promise<{ payload: Payload; summary: [string, string][] }>;
  /** One live action per target; null when repeats are harmless. */
  target(payload: Payload): string | null;
  /** `sent` stores the transaction hash before the receipt is awaited. */
  run(network: NetworkId, payload: Payload, sent: (hash: string) => Promise<void>): Promise<RunOutcome>;
};
