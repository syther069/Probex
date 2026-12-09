import Link from 'next/link';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'yes' | 'no' | 'ai' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-cta text-on-cta hover:bg-cta/90',
  secondary: 'border border-rule-strong bg-panel text-ink hover:bg-sunken',
  ghost: 'text-ink-2 hover:bg-sunken hover:text-ink',
  yes: 'bg-yes text-on-yes hover:bg-yes/90',
  no: 'bg-no text-on-no hover:bg-no/90',
  ai: 'bg-ai text-on-ai hover:bg-ai/90',
  danger: 'border border-danger/40 text-danger hover:bg-danger/10',
};

const SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 gap-1.5 px-3 text-[13px]',
  md: 'h-10 gap-2 px-4 text-sm',
  lg: 'h-12 gap-2 px-5 text-[15px]',
};

export function buttonClasses(variant: ButtonVariant = 'primary', size: ButtonSize = 'md', className?: string) {
  return cx(
    'inline-flex select-none items-center justify-center whitespace-nowrap rounded-lg font-medium',
    'transition-[background-color,color,border-color,transform] duration-150 ease-out-expo active:translate-y-px',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta focus-visible:ring-offset-2 focus-visible:ring-offset-page',
    'disabled:cursor-not-allowed disabled:opacity-50 aria-busy:cursor-progress',
    VARIANTS[variant],
    SIZES[size],
    className,
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  href?: string;
  icon?: ReactNode;
}

const Spinner = () => (
  <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
);

const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading = false, href, icon, className, children, type = 'button', ...rest },
  ref,
) {
  const classes = buttonClasses(variant, size, className);
  if (href) {
    return (
      <Link href={href} className={classes}>
        {icon}
        {children}
      </Link>
    );
  }
  return (
    <button ref={ref} type={type} aria-busy={loading || undefined} className={classes} {...rest}>
      {loading ? <Spinner /> : icon}
      {children}
    </button>
  );
});

export default Button;
