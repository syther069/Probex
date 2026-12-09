import type { ReactNode } from 'react';
import DetailSection from './DetailSection';

/** Why this market exists: the X Intent behind it, its sources and resolution criteria. */
export default function IntentSection({ children }: { children: ReactNode }) {
  return <DetailSection id="intent" title="Why this market exists">{children}</DetailSection>;
}
