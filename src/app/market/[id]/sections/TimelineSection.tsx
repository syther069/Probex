import type { ReactNode } from 'react';
import DetailSection from './DetailSection';

/** Resolution rules and the market's lifecycle from open to settlement. */
export default function TimelineSection({ children }: { children: ReactNode }) {
  return <DetailSection id="rules" title="Rules and timeline">{children}</DetailSection>;
}
