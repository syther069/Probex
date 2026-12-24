'use client';

import React, { useState } from 'react';
import type { PromotionCandidate } from '@/lib/markets/promotion-queue';
import type { NetworkId } from '@/lib/networks';
import { ActionButton } from '../ActionConfirm';
import { PromotionCard } from './PromotionCard';

export default function PromotionReview({ base, network, candidates }: { base: string; network: NetworkId; candidates: PromotionCandidate[] }) {
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const waiting = candidates.filter((c) => c.status === 'queued').length;
  const action = { base, network };

  return <div className="space-y-4">
    <ActionButton {...action} kind="promotion.refresh" input={{}} label="Refresh from venues" />
    <p className="text-xs text-ink-2">{waiting} waiting for review, biggest odds gap first</p>
    {candidates.length === 0 ? <p className="text-sm text-ink-2">No candidates yet.</p> : null}
    {candidates.map((c) => <PromotionCard key={c.id} candidate={c} confirmMatch={confirmed[c.id] === true}
      onConfirmMatch={(value) => setConfirmed((prev) => ({ ...prev, [c.id]: value }))}>
      {c.status === 'queued' ? <div className="mt-3 flex flex-wrap gap-2">
        <ActionButton {...action} kind="promotion.approve" label="Approve" tone="primary" disabled={c.quality.blocked}
          input={{ id: c.id, seenUpdatedAt: c.updatedAt, confirmMatch: confirmed[c.id] === true }} />
        <ActionButton {...action} kind="promotion.reject" input={{ id: c.id }} label="Reject" />
      </div> : null}
      {c.status === 'failed' ? <div className="mt-3"><ActionButton {...action} kind="promotion.retry" input={{ id: c.id }} label="Retry" /></div> : null}
    </PromotionCard>)}
  </div>;
}
