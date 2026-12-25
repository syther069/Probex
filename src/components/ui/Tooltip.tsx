'use client';

import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { cx } from './cx';

/** Why a tooltip is open. It stays open while one of these holds. */
type Why = { hover: boolean; focus: boolean; tap: boolean };
type TipEvent = 'hover' | 'unhover' | 'focus' | 'blur' | 'tap' | 'close';

export const CLOSED: Why = { hover: false, focus: false, tap: false };
export const isOpen = (why: Why) => why.hover || why.focus || why.tap;

export function tipReducer(why: Why, event: TipEvent): Why {
  switch (event) {
    case 'hover': return { ...why, hover: true };
    case 'unhover': return { ...why, hover: false };
    case 'focus': return { ...why, focus: true };
    case 'blur': return { ...why, focus: false, tap: false };
    // A second tap closes it, even with the mouse still on it.
    case 'tap': return why.tap ? CLOSED : { ...why, tap: true };
    case 'close': return CLOSED;
  }
}

type Size = { width: number; height: number };
const EDGE = 8;
/** The sticky top bar and, on a phone, the tab bar at the bottom. */
const BARS = 72;

/** Centred on the trigger, but always inside the screen; on the other side when the wanted one has no room. In viewport pixels. */
export function placeTip(trigger: Size & { left: number; top: number }, tip: Size, view: Size, side: 'top' | 'bottom'): { left: number; top: number } {
  const above = trigger.top - tip.height;
  const below = trigger.top + trigger.height;
  const roomAbove = above >= BARS;
  const roomBelow = below + tip.height <= view.height - BARS;
  const centred = trigger.left + trigger.width / 2 - tip.width / 2;
  return {
    left: Math.max(EDGE, Math.min(centred, view.width - tip.width - EDGE)),
    top: (side === 'top' ? roomAbove || !roomBelow : roomAbove && !roomBelow) ? above : below,
  };
}

/** The visible bubble, in the body so no scrolling table or rounded panel can cut it off. */
function Bubble({ anchor, bubble, side, children }: { anchor: RefObject<HTMLElement>; bubble: RefObject<HTMLDivElement>; side: 'top' | 'bottom'; children: string }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      if (!anchor.current || !bubble.current) return;
      const tip = { width: bubble.current.offsetWidth, height: bubble.current.offsetHeight };
      const spot = placeTip(anchor.current.getBoundingClientRect(), tip, { width: document.documentElement.clientWidth, height: window.innerHeight }, side);
      setAt({ left: spot.left + window.scrollX, top: spot.top + window.scrollY });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor, bubble, side]);
  return createPortal(
    // The padding joins the bubble to its trigger, so the mouse can move onto the text without closing it.
    <div ref={bubble} aria-hidden style={at ?? { left: 0, top: 0, visibility: 'hidden' }} className="absolute z-[90] w-max max-w-[min(280px,calc(100vw-16px))] py-2">
      <div className="rounded-lg border border-rule-strong bg-panel px-3 py-2 text-left text-xs font-normal leading-snug tracking-normal text-ink shadow-card">{children}</div>
    </div>,
    document.body,
  );
}

/** Extra explanation on hover, keyboard focus or tap. Escape or a tap elsewhere closes it. The trigger is described by the text. */
export default function Tooltip({
  label, children, side = 'top', className,
}: { label: string; children: ReactNode; side?: 'top' | 'bottom'; className?: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const [why, send] = useReducer(tipReducer, CLOSED);
  const open = isOpen(why);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!trigger.current?.contains(target) && !bubble.current?.contains(target)) send('close');
    };
    // Before anything else, so Escape closes the tooltip and not the dialog around it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      send('close');
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <span
      className={cx('relative inline-flex', className)}
      // A finger also "enters" what it taps; only a mouse or a pen can hover.
      onPointerEnter={(e) => { if (e.pointerType !== 'touch') send('hover'); }}
      onPointerLeave={(e) => { if (e.pointerType !== 'touch') send('unhover'); }}
    >
      <button
        ref={trigger} type="button" aria-describedby={id}
        onClick={() => send('tap')}
        onFocus={(e) => { if (e.target.matches(':focus-visible')) send('focus'); }}
        onBlur={() => send('blur')}
        className={cx(
          'relative inline-flex rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
          // A 24 pixel target around a small icon that takes no room in the row.
          "after:absolute after:left-1/2 after:top-1/2 after:h-6 after:w-6 after:-translate-x-1/2 after:-translate-y-1/2 after:content-['']",
        )}
      >
        {children}
      </button>
      <span role="tooltip" id={id} className="hidden">{label}</span>
      {open && <Bubble anchor={trigger} bubble={bubble} side={side}>{label}</Bubble>}
    </span>
  );
}
