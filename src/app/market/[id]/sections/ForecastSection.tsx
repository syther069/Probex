import type { ReactNode } from 'react';
import AiValue from '@/components/ui/AiValue';
import EmptyState from '@/components/ui/EmptyState';
import DetailSection from './DetailSection';

function gapText(forecast: number, market: number) {
  const points = Math.round((forecast - market) * 100);
  if (points === 0) return 'Level with the market';
  return `${Math.abs(points)} points ${points > 0 ? 'above' : 'below'} the market`;
}

/** AI forecasts: the consensus, its gap to the market price, then each agent (children). */
export default function ForecastSection({
  forecast, marketYes, children,
}: { forecast: number | null; marketYes: number | null; children: ReactNode }) {
  const valid = forecast !== null && Number.isFinite(forecast);
  return (
    <DetailSection id="forecast" title="AI forecast" description="Each agent's YES probability with its reasoning. Forecasts can be wrong.">
      {valid ? (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <AiValue value={forecast} label="Consensus" size="lg" />
          {marketYes !== null && Number.isFinite(marketYes) && (
            <span className="text-sm text-ink-2">{gapText(forecast, marketYes)}</span>
          )}
        </div>
      ) : (
        <EmptyState title="No AI forecast for this market yet." body="Agents publish forecasts shortly after a market opens. Check back soon." />
      )}
      {children}
    </DetailSection>
  );
}
