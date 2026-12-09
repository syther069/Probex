import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';

export const fieldClasses = cx(
  'h-11 w-full rounded-lg border border-rule-strong bg-sunken px-3 text-base text-ink placeholder:text-ink-3',
  'transition-[border-color,box-shadow] duration-150 ease-out-expo',
  'focus:border-ink-2 focus:outline-none focus:ring-2 focus:ring-cta/40',
  'aria-[invalid=true]:border-danger disabled:opacity-50',
);

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label: string;
  hint?: string;
  error?: string;
  hideLabel?: boolean;
  trailing?: ReactNode;
}

const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, hint, error, hideLabel, trailing, className, id, ...rest },
  ref,
) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const described = [hint && `${inputId}-hint`, error && `${inputId}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <div className={cx('space-y-1.5', className)}>
      <label htmlFor={inputId} className={cx('block text-[13px] font-medium text-ink-2', hideLabel && 'sr-only')}>{label}</label>
      <div className="relative">
        <input ref={ref} id={inputId} aria-invalid={error ? true : undefined} aria-describedby={described} className={cx(fieldClasses, Boolean(trailing) && 'pr-16')} {...rest} />
        {trailing && <div className="absolute inset-y-0 right-2 flex items-center">{trailing}</div>}
      </div>
      {hint && !error && <p id={`${inputId}-hint`} className="text-xs text-ink-3">{hint}</p>}
      {error && <p id={`${inputId}-error`} className="text-xs text-danger">{error}</p>}
    </div>
  );
});

export default Input;
