import { aiPickLabel, priceDisplay, type Token } from '@/lib/market-display';
import { aiPicksYes } from '@/lib/market-insight';

/**
 * V1 stake modal summary: the real pool split (from the pools, mapped to YES/NO sides) and the AI's pick and
 * forecast, each on its own labeled line. Presentational only, so it can be render-tested. The pool split is a split
 * of stakes, not a probability; the AI forecast is the model's YES probability.
 */
export function StakeSummary(props: {
  prediction: string | null | undefined;
  /** The AI pick to show. Pass null when the market has no real ArcSignal forecast; omitted, it is read from prediction. */
  aiPick?: Token | null;
  /** The stored AI probability, 0–100 scale, or null when there is no forecast. */
  forecastYesPercent: number | null;
  followPoolRaw: bigint;
  fadePoolRaw: bigint;
}) {
  const followBacksYes = aiPicksYes(props.prediction);
  const total = props.followPoolRaw + props.fadePoolRaw;
  const yesPool = followBacksYes ? props.followPoolRaw : props.fadePoolRaw;
  const pool = total > 0n ? priceDisplay({ kind: 'v1-pool', yesShare: Number((yesPool * 1000n) / total) / 1000 }) : null;
  const aiPick = props.aiPick !== undefined ? props.aiPick : aiPickLabel(props.prediction);
  const forecast = props.forecastYesPercent === null ? null
    : priceDisplay({ kind: 'ai-forecast', yesProbability: props.forecastYesPercent / 100 });

  return (
    <div className="flex flex-col gap-0.5 font-mono text-[13px] text-[#b0abb5]">
      <span>
        <span className="font-semibold">Pool share</span>{' '}
        <span className="text-[#f1eef4] tabular-nums">{pool ? pool.text : 'No stakes yet'}</span>
      </span>
      {aiPick && (
        <span>
          <span className="font-semibold text-[#ddb7ff]">AI: {aiPick}</span>
          {forecast && <span className="tabular-nums">{' · '}{forecast.label} {forecast.text}</span>}
        </span>
      )}
    </div>
  );
}
