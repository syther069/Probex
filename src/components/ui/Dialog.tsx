'use client';

import { useId, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cx } from './cx';
import { useDialogFocus } from './useDialog';

export interface OverlayProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** Hide the visible heading (it stays available to screen readers). */
  hideTitle?: boolean;
}

export type OverlayLayout = 'dialog' | 'sheet' | 'drawer-right' | 'drawer-left';

const LAYOUTS: Record<OverlayLayout, { frame: string; panel: string }> = {
  dialog: {
    frame: 'items-center justify-center p-4',
    panel: 'relative w-full max-w-md max-h-[calc(100dvh-32px)] rounded-2xl animate-[overlay-in_220ms_cubic-bezier(0.22,1,0.36,1)]',
  },
  sheet: {
    frame: 'items-end justify-center sm:items-center sm:p-4',
    panel: 'absolute inset-x-0 bottom-0 max-h-[88dvh] rounded-t-2xl pb-[env(safe-area-inset-bottom)] sm:relative sm:w-full sm:max-w-md sm:rounded-2xl animate-[sheet-in_260ms_cubic-bezier(0.22,1,0.36,1)]',
  },
  'drawer-right': {
    frame: 'justify-end',
    panel: 'relative h-full w-full max-w-sm rounded-l-2xl animate-[drawer-in_260ms_cubic-bezier(0.22,1,0.36,1)]',
  },
  'drawer-left': {
    frame: 'justify-start',
    panel: 'relative h-full w-full max-w-sm rounded-r-2xl animate-[drawer-in_260ms_cubic-bezier(0.22,1,0.36,1)]',
  },
};

const noop = () => () => {};

/** Shared modal frame for Dialog, Sheet and Drawer. Portaled to <body> so a blurred or transformed ancestor cannot clip it. */
export function Overlay({ open, onClose, title, description, children, footer, className, hideTitle, layout }: OverlayProps & { layout: OverlayLayout }) {
  const titleId = useId();
  const descriptionId = useId();
  const ref = useDialogFocus(open, onClose);
  const client = useSyncExternalStore(noop, () => true, () => false);
  if (!open) return null;
  const { frame, panel } = LAYOUTS[layout];
  const node = (
    <div className={cx('fixed inset-0 z-[80] flex', frame)}>
      <div aria-hidden className="absolute inset-0 bg-ink/40 backdrop-blur-[2px] dark:bg-black/60" onClick={onClose} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={cx('flex flex-col overflow-hidden border border-rule bg-panel text-ink shadow-card focus:outline-none overscroll-contain', panel, className)}
      >
        <div className={cx('flex items-start justify-between gap-4 px-5 pt-5', hideTitle && 'absolute right-0 top-0')}>
          <div className={cx('min-w-0', hideTitle && 'sr-only')}>
            <h2 id={titleId} className="text-lg font-semibold tracking-[-0.01em]">{title}</h2>
            {description && <p id={descriptionId} className="mt-1 text-sm text-ink-2">{description}</p>}
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="-mr-1.5 -mt-1 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-ink-2 hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
          >
            <X aria-hidden className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-4">{children}</div>
        {footer && <div className="border-t border-rule px-5 py-4">{footer}</div>}
      </div>
    </div>
  );
  return client ? createPortal(node, document.body) : node;
}

export default function Dialog(props: OverlayProps) {
  return <Overlay {...props} layout="dialog" />;
}
