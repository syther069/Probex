import { useId } from 'react';
import { cx } from './cx';
import { fieldClasses } from './Input';
import { formatUsdc } from './format';

/** Dollar amount entry with balance and Max. Value is kept as the raw string the user typed. */
export default function AmountInput({
  value, onChange, balance, onMax, testnet, label = 'Amount', error, disabled, className,
}: {
  value: string;
  onChange: (value: string) => void;
  balance?: number | null;
  onMax?: () => void;
  testnet: boolean;
  label?: string;
  error?: string;
  disabled?: boolean;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cx('space-y-1.5', className)}>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-[13px] font-medium text-ink-2">{label}</label>
        {balance !== undefined && (
          <span className="num font-mono text-xs text-ink-3">Balance {formatUsdc(balance, { test: testnet })}</span>
        )}
      </div>
      <div className="relative">
        <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center font-mono text-ink-3">$</span>
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={value}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={e => onChange(e.target.value.replace(/[^0-9.]/g, ''))}
          className={cx(fieldClasses, 'num h-12 pl-7 pr-16 font-mono text-lg')}
        />
        {onMax && (
          <button
            type="button"
            onClick={onMax}
            disabled={disabled}
            className="absolute inset-y-2 right-2 rounded-md border border-rule px-2.5 text-xs font-medium text-ink-2 hover:bg-panel hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
          >
            Max
          </button>
        )}
      </div>
      {error && <p id={`${id}-error`} className="text-xs text-danger">{error}</p>}
    </div>
  );
}
