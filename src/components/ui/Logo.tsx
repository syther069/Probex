import { cx } from './cx';

interface LogoProps {
  size?: number;
  className?: string;
  /** Show the "Probex" wordmark next to the mark. */
  wordmark?: boolean;
}

/** One half of the split X. The other half is the same shape turned 180 degrees about the centre. */
export const LOGO_HALF =
  'M156 192H275C318 192 344 208 364 236L396 286Q400 293 404 286L470 192H652V258L160 500C205 478 235 445 235 400C235 365 215 341 190 320C165 299 148 280 148 245V200Q148 192 156 192Z';
export const LOGO_VIEWBOX = '136 135 528 528';
export const LOGO_TURN = 'rotate(180 400 399)';

/** Probex mark: an X split by a diagonal cut. Filled with the mark role, so it is moss on cream and mint on canopy. */
export default function Logo({ size = 28, className, wordmark = false }: LogoProps) {
  return (
    <span className={cx('inline-flex items-center gap-2', className)}>
      <svg width={size} height={size} viewBox={LOGO_VIEWBOX} role="img" aria-label="Probex" className="shrink-0 fill-mark">
        <title>Probex</title>
        <path d={LOGO_HALF} />
        <path d={LOGO_HALF} transform={LOGO_TURN} />
      </svg>
      {wordmark && <span className="text-[17px] font-semibold tracking-[-0.02em] text-ink">Probex</span>}
    </span>
  );
}
