import { ImageResponse } from 'next/og';
import { ROLES } from '@/lib/design/tokens';
import { getIndexedMarketById } from '@/lib/indexed-markets';
import { getSignals } from '@/lib/signal-intelligence/repository';
import { validMarketId } from '@/lib/v2-api';
import { buildScope } from '@/lib/market-scope';
import { getV2Market } from '@/lib/v2-repository';
import { toSerializableV2Markets } from '@/lib/v2-market-adapter';

export const alt = 'Probex market: AI forecast';
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';
// Share cards get hit by link-preview bots; rebuild each one at most every 5 minutes.
export const revalidate = 300;

async function loadQuestion(id: string): Promise<string | null> {
  try {
    const scope = buildScope();
    if (scope.enabled && validMarketId(id)) {
      const record = await getV2Market(scope, id).catch(() => null);
      if (record) return (await toSerializableV2Markets([record], scope))[0]?.question ?? null;
    }
    return (await getIndexedMarketById(id))?.question ?? null;
  } catch {
    return null;
  }
}

export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [question, signals] = await Promise.all([
    loadQuestion(id),
    getSignals(id).catch(() => []),
  ]);
  const aiSignals = signals.filter((s) => !s.agentId.startsWith('baseline-'));
  const sorted = aiSignals.map((s) => s.probability).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const medianValue = sorted.length === 0 ? null : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const median = medianValue === null ? null : `${(medianValue * 100).toFixed(0)}%`;
  const consensus = median !== null;

  const c = ROLES.dark;
  return new ImageResponse(
    (
      <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', width: '100%', height: '100%', background: c.page, color: c.ink, padding: 64 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, fontSize: 28, color: c['ink-2'] }}>
          <span style={{ color: c.ink, fontWeight: 600 }}>Probex</span>
          <span>AI-guided prediction market on Arc</span>
        </div>
        <div style={{ display: 'flex', fontSize: 58, lineHeight: 1.15, fontWeight: 600, letterSpacing: -1 }}>
          {(question ?? 'Every market comes with an AI forecast.').slice(0, 140)}
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 48, borderTop: `2px solid ${c.rule}`, paddingTop: 28 }}>
          {median ? (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span style={{ fontSize: 22, color: c['ink-2'] }}>AI forecast</span>
              <span style={{ fontSize: 56, color: c.ai, fontWeight: 600 }}>{median} YES</span>
            </div>
          ) : null}
          <div style={{ display: 'flex', color: c['ink-2'], fontSize: 24, paddingBottom: 10 }}>
            {consensus ? `Median of ${aiSignals.length} AI forecasts, scored in public` : 'AI forecasts are scored in public'}
          </div>
        </div>
      </div>
    ),
    { ...size },
  );
}
