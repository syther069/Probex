'use client';

import { Overlay, type OverlayProps } from './Dialog';

/** Bottom sheet below 640px, centered dialog above. Used for trading and account flows on mobile. */
export default function Sheet(props: OverlayProps) {
  return <Overlay {...props} layout="sheet" />;
}
