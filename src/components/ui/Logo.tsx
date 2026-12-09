import { cx } from './cx';

interface LogoProps {
  size?: number;
  className?: string;
  /** Show the "Probex" wordmark next to the mark. */
  wordmark?: boolean;
}

/** Probex mark: gold triangle (AI) with a mint zigzag (market). Colors follow the active theme. */
export default function Logo({ size = 28, className, wordmark = false }: LogoProps) {
  return (
    <span className={cx('inline-flex items-center gap-2', className)}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        role="img"
        aria-label="Probex"
        className="shrink-0"
      >
        <title>Probex</title>
        <path
          d="M16 4.5 28.5 27H3.5Z"
          className="stroke-ai"
          strokeWidth={2.6}
          strokeLinejoin="round"
        />
        <path
          d="M2.5 19.5 7 13l4 5.5L15.5 11l4 6.5L24 10.5l5.5 7"
          className="stroke-mark"
          strokeWidth={2.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {wordmark && <span className="text-[17px] font-semibold tracking-[-0.02em] text-ink">Probex</span>}
    </span>
  );
}
