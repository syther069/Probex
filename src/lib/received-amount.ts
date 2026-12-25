/** A USDC balance and whose it is: the wallet on one network. */
export type OwnedBalance = { owner: string; amount: number };

/** What arrived since the last reading, or null. Two owners are never compared: switching wallets is not a payment. */
export function receivedAmount(previous: OwnedBalance | null, current: OwnedBalance): number | null {
  if (!previous || previous.owner !== current.owner) return null;
  const received = current.amount - previous.amount;
  return received > 0.01 ? received : null;
}
