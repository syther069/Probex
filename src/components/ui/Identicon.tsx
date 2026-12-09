import { cx } from './cx';

/** 5x5 mirrored cells from an address's hex digits: the same address always draws the same mark. */
export function identiconCells(address: string): boolean[] {
  const hex = address.toLowerCase().replace(/^0x/, '').padEnd(15, '0');
  const cells: boolean[] = [];
  for (let row = 0; row < 5; row++) {
    const half = [0, 1, 2].map((col) => parseInt(hex[row * 3 + col], 16) % 2 === 0);
    cells.push(half[0], half[1], half[2], half[1], half[0]);
  }
  return cells;
}

export default function Identicon({ address, className }: { address: string; className?: string }) {
  const cells = identiconCells(address);
  return (
    <svg viewBox="-1.5 -1.5 8 8" aria-hidden className={cx('rounded-full bg-sunken text-ink-2', className)} shapeRendering="crispEdges">
      {cells.map((on, i) => on && <rect key={i} x={i % 5} y={Math.floor(i / 5)} width="1" height="1" fill="currentColor" />)}
    </svg>
  );
}
