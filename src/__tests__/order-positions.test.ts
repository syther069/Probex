import { describe, expect, it } from 'vitest';
import { orderPositions } from '@/app/portfolio/orderPositions';

describe('orderPositions', () => {
  it('puts claimable positions first', () => {
    const list = [
      { id: 'a', claimable: false },
      { id: 'b', claimable: true },
      { id: 'c' },
      { id: 'd', claimable: true },
    ];
    expect(orderPositions(list).map((p) => p.id)).toEqual(['b', 'd', 'a', 'c']);
  });

  it('keeps the original order otherwise and does not mutate the input', () => {
    const list = [{ id: 'x', claimable: false }, { id: 'y', claimable: false }, { id: 'z', claimable: false }];
    const copy = [...list];
    expect(orderPositions(list).map((p) => p.id)).toEqual(['x', 'y', 'z']);
    expect(list).toEqual(copy);
  });

  it('returns an empty list for no positions', () => {
    expect(orderPositions([])).toEqual([]);
  });
});
