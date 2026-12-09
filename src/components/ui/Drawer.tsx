'use client';

import { Overlay, type OverlayProps } from './Dialog';

/** Full-height side panel, for filters and secondary detail. */
export default function Drawer({ side = 'right', ...props }: OverlayProps & { side?: 'right' | 'left' }) {
  return <Overlay {...props} layout={side === 'right' ? 'drawer-right' : 'drawer-left'} />;
}
