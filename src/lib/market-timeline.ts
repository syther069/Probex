export type StepState = 'complete' | 'active' | 'upcoming' | 'cancelled';
export type StepIcon = 'open' | 'trading' | 'lock' | 'oracle' | 'dispute' | 'settle' | 'void';

export interface TimelineStepData {
  title: string;
  desc: string;
  /** Short status text shown on the right when there is no timestamp. */
  label?: string;
  /** Unix seconds; the UI formats it as a local date and time. */
  timestamp?: number;
  state: StepState;
  icon: StepIcon;
}

export interface TimelineInput {
  /** Market close time, unix seconds. */
  resolutionTime: number;
  resolved: boolean;
  outcome?: string;
  status?: string;
  openedAt?: number;
  /** Unix seconds. */
  now: number;
  /** V2.1 only: seconds before close when trading stops. Non-null marks a V2.1 market. */
  tradingCutoff?: number | null;
  /** Dispute window in seconds. */
  livenessSeconds?: number;
}

export function tradingStopTime(closeTime: number, cutoffSeconds?: number | null): number | null {
  if (cutoffSeconds === null || cutoffSeconds === undefined || !Number.isFinite(cutoffSeconds)) return null;
  return closeTime - cutoffSeconds;
}

function durationText(seconds: number): string {
  if (seconds % 86400 === 0) { const d = seconds / 86400; return `${d} day${d === 1 ? '' : 's'}`; }
  if (seconds % 3600 === 0) { const h = seconds / 3600; return `${h} hour${h === 1 ? '' : 's'}`; }
  return `${Math.round(seconds / 60)} minutes`;
}

export function buildTimelineSteps(input: TimelineInput): TimelineStepData[] {
  const { resolutionTime, resolved, outcome, status, openedAt, now } = input;
  const isPastResolution = now >= resolutionTime;
  const isCancelled = status === 'VOIDED' || status === 'CANCELLED' || outcome === 'CANCELLED' || outcome === 'VOIDED';
  const isResolved = resolved || status === 'RESOLVED';
  const isPending = !isResolved && !isCancelled && (status === 'PENDING_RESOLUTION' || isPastResolution);
  const stopAt = tradingStopTime(resolutionTime, input.tradingCutoff);

  if (stopAt === null) return buildLegacySteps({ resolutionTime, outcome, openedAt, isPastResolution, isCancelled, isResolved, isPending });

  const tradingStopped = isCancelled || isResolved || isPending || now >= stopAt;
  const dispute = input.livenessSeconds ? durationText(input.livenessSeconds) : 'the dispute window';

  return [
    {
      title: '1. Market Opened',
      desc: 'The market opens with AMM liquidity, so YES and NO shares can be bought and sold right away.',
      timestamp: openedAt,
      label: openedAt ? undefined : 'Contract deployed',
      state: 'complete',
      icon: 'open',
    },
    {
      title: '2. Trading',
      desc: 'Buy or sell YES and NO shares at the AMM price. You can exit before the market closes.',
      label: isCancelled ? 'Halted' : tradingStopped ? 'Trading closed' : 'Open',
      state: isCancelled ? 'cancelled' : tradingStopped ? 'complete' : 'active',
      icon: 'trading',
    },
    {
      title: '3. Trading Stops',
      desc: `Trading stops ${durationText(input.tradingCutoff as number)} before the market closes.`,
      timestamp: stopAt,
      state: isCancelled ? 'cancelled' : tradingStopped ? 'complete' : 'upcoming',
      icon: 'lock',
    },
    {
      title: '4. Market Closes',
      desc: 'After close, an operator proposes the result from the stated resolution source.',
      timestamp: resolutionTime,
      state: isCancelled ? 'cancelled' : isPastResolution || isResolved ? 'complete' : 'upcoming',
      icon: 'oracle',
    },
    {
      title: '5. Dispute Window',
      desc: `Anyone can dispute the proposed result by posting a bond during ${dispute}. If no one disputes, it stands.`,
      label: isCancelled ? 'Voided' : isResolved ? 'Closed' : isPending ? 'Awaiting result' : 'After close',
      state: isCancelled ? 'cancelled' : isResolved ? 'complete' : isPending ? 'active' : 'upcoming',
      icon: 'dispute',
    },
    {
      title: '6. Settlement',
      desc: isCancelled
        ? 'The market was voided because it was not settled in time. Collateral can be redeemed.'
        : isResolved
        ? `${outcome ? `Settled: ${outcome} wins. ` : 'Settled. '}Each winning share redeems for 1 USDC.`
        : 'Once settled, each winning share redeems for 1 USDC. If the market is not settled within the void window, it is voided and collateral can be redeemed.',
      label: isCancelled ? 'Redeem collateral' : isResolved ? 'Redemption open' : 'Pending',
      state: isCancelled ? 'cancelled' : isResolved ? 'complete' : 'upcoming',
      icon: isCancelled ? 'void' : 'settle',
    },
  ];
}

function buildLegacySteps(a: {
  resolutionTime: number; outcome?: string; openedAt?: number; isPastResolution: boolean;
  isCancelled: boolean; isResolved: boolean; isPending: boolean;
}): TimelineStepData[] {
  const { isCancelled, isResolved, isPending, isPastResolution, outcome } = a;
  return [
    {
      title: '1. Market Opened',
      desc: 'AI hypothesis formulated & on-chain trading pool initialized',
      timestamp: a.openedAt,
      label: a.openedAt ? undefined : 'Contract Deployed',
      state: 'complete',
      icon: 'open',
    },
    {
      title: '2. Trading Active',
      desc: 'Participants stake Follow or Fade into non-custodial liquidity',
      label: isCancelled ? 'Halted' : isResolved || isPending ? 'Trading Closed' : 'Open until lock',
      state: isCancelled ? 'cancelled' : isResolved || isPending ? 'complete' : 'active',
      icon: 'trading',
    },
    {
      title: '3. Market Lock',
      desc: 'Trading disabled upon reaching expiration countdown cutoff',
      timestamp: a.resolutionTime,
      state: isCancelled ? 'cancelled' : isResolved || isPending || isPastResolution ? 'complete' : 'upcoming',
      icon: 'lock',
    },
    {
      title: '4. Oracle Resolution',
      desc: 'Data feed queries verified oracle sources for ground truth outcome',
      label: isCancelled ? 'Voided' : isResolved ? 'Verified' : isPending ? 'Awaiting Oracle Feed' : 'At cutoff',
      state: isCancelled ? 'cancelled' : isResolved ? 'complete' : isPending ? 'active' : 'upcoming',
      icon: 'oracle',
    },
    {
      title: '5. Settlement & Payouts',
      desc: isCancelled
        ? 'Market voided; stake refund claims enabled'
        : isResolved
        ? outcome ? `Settled: ${outcome} wins on-chain` : 'Settled on-chain'
        : 'Pro-rata pool claims enabled upon final oracle signature',
      label: isCancelled ? 'Refunds Open' : isResolved ? 'Payouts Open' : 'Pending Settlement',
      state: isCancelled ? 'cancelled' : isResolved ? 'complete' : 'upcoming',
      icon: isCancelled ? 'void' : 'settle',
    },
  ];
}
