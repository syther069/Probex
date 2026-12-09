/** Claimable positions first; otherwise keeps the given order. Returns a new array. */
export function orderPositions<T extends { claimable?: boolean }>(positions: readonly T[]): T[] {
  return [...positions.filter((p) => p.claimable === true), ...positions.filter((p) => p.claimable !== true)];
}
