'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

const motionQuery = '(prefers-reduced-motion: reduce)';
const subscribeMotion = (notify: () => void) => {
  const media = window.matchMedia(motionQuery);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
};

/** True when motion is allowed (the user has not asked for reduced motion). False on the server. */
export function useMotionOk() {
  return !useSyncExternalStore(subscribeMotion, () => window.matchMedia(motionQuery).matches, () => true);
}

const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]';

type Focusable = object;

/**
 * Where focus goes when a dialog opens: stay where React's autoFocus put it, else an element marked
 * autofocus, else the first focusable element, else the dialog itself.
 */
export function initialFocusTarget<T extends Focusable>(
  dialog: T & { contains(node: unknown): boolean },
  active: unknown,
  items: T[],
  marked: T | null,
): T {
  if (active && active !== dialog && dialog.contains(active)) return active as T;
  return marked ?? items[0] ?? dialog;
}

/** What a key press inside an open dialog does: close it, move focus to an element, or nothing. */
export function dialogKeyAction<T extends Focusable>(
  event: { key: string; shiftKey: boolean },
  active: unknown,
  items: T[],
  dialog: T,
  canClose: boolean,
): 'close' | T | null {
  if (event.key === 'Escape') return canClose ? 'close' : null;
  if (event.key !== 'Tab') return null;
  const first = items[0];
  const last = items[items.length - 1];
  if (!first) return dialog;
  if (event.shiftKey && (active === first || active === dialog)) return last;
  if (!event.shiftKey && (active === last || active === dialog)) return first;
  return null;
}

/**
 * Moves focus into an open dialog, traps Tab inside it, closes on Escape and returns focus to
 * whatever was focused before it opened.
 */
export function useDialogFocus(isOpen: boolean, onClose?: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  // Noted during render, before React applies autoFocus inside the dialog, so focus can go back there on close.
  const activeNow = () => (typeof document === 'undefined' ? null : (document.activeElement as HTMLElement | null));
  const [wasOpen, setWasOpen] = useState(isOpen);
  const [returnTo, setReturnTo] = useState<HTMLElement | null>(() => (isOpen ? activeNow() : null));
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) setReturnTo(activeNow());
  }
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    const dialog = ref.current;
    if (!isOpen || !dialog) return;
    const targets = () => Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => el.getClientRects().length > 0);
    const marked = dialog.querySelector<HTMLElement>('[data-autofocus], [autofocus]');
    initialFocusTarget(dialog, document.activeElement, targets(), marked).focus();
    const onKey = (event: KeyboardEvent) => {
      const action = dialogKeyAction(event, document.activeElement, targets(), dialog, Boolean(closeRef.current));
      if (action === null) return;
      if (action === 'close') {
        event.stopPropagation();
        closeRef.current?.();
        return;
      }
      event.preventDefault();
      action.focus();
    };
    dialog.addEventListener('keydown', onKey);
    return () => {
      dialog.removeEventListener('keydown', onKey);
      if (returnTo && returnTo !== document.body && returnTo.isConnected) returnTo.focus();
    };
  }, [isOpen, returnTo]);
  return ref;
}
