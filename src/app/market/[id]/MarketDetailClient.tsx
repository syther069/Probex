'use client';

import { marketLiquidityUsdc, versionBadge } from '@/lib/market-honesty';
import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import SignalIntelligence from '@/components/signals/SignalIntelligence';
import type { AISignal, SignalCoverageRecord } from '@/lib/signal-intelligence/types';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';
import Link from 'next/link';
import PageContainer from '@/components/layout/PageContainer';
import { MarketDetailStakeModal } from './MarketDetailStakeModal';

const ExternalV2PositionModal = dynamic(
  () => import('@/components/markets/ExternalV2PositionModal').then((mod) => mod.ExternalV2PositionModal),
  { ssr: false }
);

const SellPositionModal = dynamic(
  () => import('@/components/markets/SellPositionModal').then((mod) => mod.SellPositionModal),
  { ssr: false }
);

const AccountTradeModal = dynamic(
  () => import('@/components/account/AccountTradeModal').then((mod) => mod.AccountTradeModal),
  { ssr: false }
);
const AccountSellModal = dynamic(
  () => import('@/components/account/AccountSellModal').then((mod) => mod.AccountSellModal),
  { ssr: false }
);
import { ACCOUNTS_ENABLED } from '@/lib/account/config';
import { useProbexAccount } from '@/lib/account/useProbexAccount';

type PositionSide = 'FOLLOW' | 'FADE';

// marketProbability is the market's YES price (0–1). Before the reserves load it is NaN, which every reader treats as
// "no price"; it is never the AI probability (0–100), which is a different kind of number.
function toLiveMarketFromV2(m: Market, yesPrice: number | null): ArcSignalLiveMarket {
  const isYes = aiPicksYes(m.agentPick);
  return {
    id: m.marketId,
    source: 'internal',
    category: (m.category.toLowerCase() as any) || 'crypto',
    title: m.title,
    question: m.title,
    description: m.description || m.summary,
    outcomes: ['YES', 'NO'],
    marketProbability: yesPrice ?? Number.NaN,
    sourceUrl: `/market/${m.marketId}`,
    aiSuggestedSide: isYes ? 'YES' : 'NO',
    arcSettlement: {
      marketId: m.marketId,
      marketAddress: m.proof?.marketAddress ?? m.contractAddress,
      ammAddress: m.proof?.ammAddress,
      status: m.status ?? 'OPEN',
    },
  };
}
import { MarketProbabilityChart } from '@/components/markets/MarketProbabilityChart';
import PriceMoveNote from '@/components/markets/PriceMoveNote';
import AskGrok from '@/components/markets/AskGrok';
import EvidencePack from '@/components/markets/EvidencePack';
import TrendingBadge from '@/components/markets/TrendingBadge';
import SettlementStatus from '@/components/markets/SettlementStatus';
import ShareOnX from '@/components/markets/ShareOnX';
import { MarketTimeline } from '@/components/markets/MarketTimeline';
import { CountdownTimer } from '@/components/markets/CountdownTimer';
import { useGlobalTime } from '@/hooks/useGlobalTime';
import { Market, StakeSide } from '@/types';
import { useReadContract, useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { decodeEventLog } from 'viem';
import { ARCSIGNAL_ADDRESS, ARCSIGNAL_ABI, CANCELLATION_REFUNDS_ENABLED, arcChain } from '@/lib/contracts';
import { ARCSIGNAL_MARKET_V2_ABI, OUTCOME_TOKEN_V2_ABI, PREDICTION_MARKET_AMM_V2_ABI } from '@/lib/contracts-v2';
import { calculateParimutuelPayoutRaw } from '@/lib/parimutuel-math';
import { aiPicksYes, sideBuysYes, questionOutcome, v2YesProbability } from '@/lib/market-insight';
import { aiPickLabel, priceDisplay, sideForToken, tradeButton, type Token } from '@/lib/market-display';
import { agreementLabel, familyLabel } from '@/lib/signal-intelligence/forecast-summary';
import { detailPriceModel, PayoutCards, PriceBar, TradingWindowNote } from '@/components/markets/DetailTradeSummary';
import { tradingStatus } from '@/lib/v2_1-trade';
import { OddsGapBadge } from '@/components/markets/OddsGapBadge';
import { ResolutionCard } from '@/components/markets/ResolutionCard';
import { QuickFollowAi } from '@/components/markets/QuickFollowAi';
import XIntentPanel from '@/components/markets/XIntentPanel';
import { xIntentOwnSource, type XIntentDisplay } from '@/lib/x-intent-display';
import type { ResolutionEvidence } from '@/lib/oracle-evidence';
import { tradingDesign } from '@/components/layout/TradingDesign';
import {
  formatMarketDetailUSDC,
  toHumanUsdcNumber,
} from './marketDetailFormatters';
import toast from 'react-hot-toast';
import {
  ChevronRight,
  Brain,
  FileText,
  TrendingUp,
  TrendingDown,
  Gavel,
  CheckCircle2,
  XCircle,
  Clock,
  ShieldCheck,
  ExternalLink,
  Sparkles,
  Zap,
  AlertTriangle,
} from 'lucide-react';

type ChainMarket = {
  marketId: string;
  category: string;
  question: string;
  analysisJson: string;
  resolutionTime: bigint;
  followPool: bigint;
  fadePool: bigint;
  resolved: boolean;
  outcome: number;
};

interface MarketDetailClientProps {
  market: Market;
  resolutionEvidence: ResolutionEvidence | null;
  initialSignals?: AISignal[];
  signalCoverage?: SignalCoverageRecord;
  /** Confirmed cross-venue match: each venue's YES price for the odds-gap badge (empty otherwise). */
  oddsVenues?: { source: import('@/lib/markets/liveMarketTypes').LiveMarketSource; price: number }[];
  /** Set when the market was published from an X Intent (parsed from its analysis). */
  xIntent?: XIntentDisplay | null;
  /** Set for archived ArcSignal markets (V1 and old V2): a plain note shown above the market. */
  archivedNote?: string | null;
}

function getTimeframe(marketId: string) {
  return marketId.match(/-PRICE-(5m|15m|1h|4h|24h)-/)?.[1] ?? null;
}

function safeAddress(value: string | undefined): `0x${string}` | undefined {
  return value && /^0x[a-fA-F0-9]{40}$/.test(value) ? value as `0x${string}` : undefined;
}

export default function MarketDetailClient({ market, resolutionEvidence, initialSignals, signalCoverage, oddsVenues = [], xIntent = null, archivedNote = null }: MarketDetailClientProps) {
  const intentSource = xIntentOwnSource(xIntent);
  const [stakeModalSide, setStakeModalSide] = useState<StakeSide | null>(null);
  const [v2TradeSide, setV2TradeSide] = useState<PositionSide | null>(null);
  const [quickBetLimit, setQuickBetLimit] = useState<number | null>(null);
  const [sellOpen, setSellOpen] = useState(false);
  const [isClaiming, setIsClaiming] = useState(false);
  const [activeTab, setActiveTab] = useState<'analysis' | 'rules'>('analysis');
  const isV2 = market.protocolVersion === 2;

  const { address: walletAddress } = useAccount();
  // With Probex accounts on, balances and positions belong to the signed-in account.
  const probexAccount = useProbexAccount();
  const usingAccount = ACCOUNTS_ENABLED && probexAccount.address !== null;
  const address = usingAccount ? probexAccount.address ?? undefined : walletAddress;
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: arcChain.id });
  const v2MarketAddress = safeAddress(market.proof?.marketAddress ?? market.contractAddress);
  const v2AmmAddress = safeAddress(market.proof?.ammAddress);
  const v2YesTokenAddress = safeAddress(market.proof?.yesTokenAddress);
  const v2NoTokenAddress = safeAddress(market.proof?.noTokenAddress);

  // Read live on-chain pool data
  const { data: chainMarket, refetch: refetchMarket } = useReadContract({
    address: ARCSIGNAL_ADDRESS,
    abi: ARCSIGNAL_ABI,
    functionName: 'getMarket',
    args: [market.marketId],
    chainId: arcChain.id,
    query: { enabled: !isV2, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: followRaw, refetch: refetchFollow } = useReadContract({
    address: ARCSIGNAL_ADDRESS,
    abi: ARCSIGNAL_ABI,
    functionName: 'followStakes',
    args: address ? [market.marketId, address] : undefined,
    chainId: arcChain.id,
    query: { enabled: !!address && !isV2, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: fadeRaw, refetch: refetchFade } = useReadContract({
    address: ARCSIGNAL_ADDRESS,
    abi: ARCSIGNAL_ABI,
    functionName: 'fadeStakes',
    args: address ? [market.marketId, address] : undefined,
    chainId: arcChain.id,
    query: { enabled: !!address && !isV2, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: claimedRaw, refetch: refetchClaimed } = useReadContract({
    address: ARCSIGNAL_ADDRESS,
    abi: ARCSIGNAL_ABI,
    functionName: 'claimed',
    args: address ? [market.marketId, address] : undefined,
    chainId: arcChain.id,
    query: { enabled: !!address && !isV2, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: v2ReservesRaw, refetch: refetchV2Reserves } = useReadContract({
    address: v2AmmAddress,
    abi: PREDICTION_MARKET_AMM_V2_ABI,
    functionName: 'reserves',
    chainId: arcChain.id,
    query: { enabled: isV2 && !!v2AmmAddress, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: v2ProtocolFeeBpsRaw } = useReadContract({
    address: v2AmmAddress,
    abi: PREDICTION_MARKET_AMM_V2_ABI,
    functionName: 'protocolFeeBps',
    chainId: arcChain.id,
    query: { enabled: isV2 && !!v2AmmAddress, staleTime: 60_000 },
  });

  const { data: v2LpFeeBpsRaw } = useReadContract({
    address: v2AmmAddress,
    abi: PREDICTION_MARKET_AMM_V2_ABI,
    functionName: 'lpFeeBps',
    chainId: arcChain.id,
    query: { enabled: isV2 && !!v2AmmAddress, staleTime: 60_000 },
  });

  const { data: v2YesBalanceRaw, refetch: refetchV2YesBalance } = useReadContract({
    address: v2YesTokenAddress,
    abi: OUTCOME_TOKEN_V2_ABI,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: arcChain.id,
    query: { enabled: isV2 && !!address && !!v2YesTokenAddress, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: v2NoBalanceRaw, refetch: refetchV2NoBalance } = useReadContract({
    address: v2NoTokenAddress,
    abi: OUTCOME_TOKEN_V2_ABI,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: arcChain.id,
    query: { enabled: isV2 && !!address && !!v2NoTokenAddress, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const liveMarket = chainMarket as ChainMarket | undefined;
  const v2Reserves = v2ReservesRaw as readonly [bigint, bigint] | undefined;
  const followPoolRaw = isV2
    ? v2Reserves?.[0] ?? BigInt(market.followPoolRaw ?? 0)
    : liveMarket?.followPool ?? BigInt(market.followPoolRaw ?? 0);
  const fadePoolRaw = isV2
    ? v2Reserves?.[1] ?? BigInt(market.fadePoolRaw ?? 0)
    : liveMarket?.fadePool ?? BigInt(market.fadePoolRaw ?? 0);

  // Unit-aware pool conversion - never double scales
  const followPool = isV2
    ? toHumanUsdcNumber(followPoolRaw)
    : liveMarket?.followPool !== undefined
    ? toHumanUsdcNumber(liveMarket.followPool)
    : market.followPoolRaw
    ? toHumanUsdcNumber(BigInt(market.followPoolRaw))
    : toHumanUsdcNumber(market.followPool);

  const fadePool = isV2
    ? toHumanUsdcNumber(fadePoolRaw)
    : liveMarket?.fadePool !== undefined
    ? toHumanUsdcNumber(liveMarket.fadePool)
    : market.fadePoolRaw
    ? toHumanUsdcNumber(BigInt(market.fadePoolRaw))
    : toHumanUsdcNumber(market.fadePool);

  const totalPool = followPool + fadePool;
  // V2 reserves are outcome-token counts. Liquidity is the USDC the market holds, the same indexed figure the server renders.
  const liquidityUsdc = isV2 ? marketLiquidityUsdc(market.followPoolRaw, market.fadePoolRaw) : totalPool;
  const isFollowAi = aiPicksYes(market.agentPick);
  // Only a real ArcSignal forecast is shown as AI output. agentPick still names the V1 follow side either way.
  const aiPick = market.hasForecast ? aiPickLabel(market.agentPick) : null;
  const forecastYes = aiPick && Number.isFinite(market.probability) && market.probability! >= 0 && market.probability! <= 100
    ? market.probability! / 100 : null;
  const forecastDisplay = forecastYes !== null ? priceDisplay({ kind: 'ai-forecast', yesProbability: forecastYes }) : null;

  // V2 AMM: the scarcer token is the pricier one, so P(YES) = noReserve / total. Only from live reserves: the indexed
  // fallback holds liabilities, not prices, so before the reserves load the page shows a loading state.
  const v2YesProb = isV2 && v2Reserves ? v2YesProbability(v2Reserves[0], v2Reserves[1]) : null;
  const priceModel = detailPriceModel({
    isV2,
    prediction: market.agentPick,
    followPoolRaw,
    fadePoolRaw,
    v2YesProbability: v2YesProb,
  });
  const { followToken } = priceModel;
  const buyYes = tradeButton({ token: 'YES', aiPick });
  const buyNo = tradeButton({ token: 'NO', aiPick });
  const yesPoolHuman = followToken === 'YES' ? followPool : fadePool;
  const noPoolHuman = followToken === 'YES' ? fadePool : followPool;
  // V1 trades on chain as Follow (0) / Fade (1); V2 as FOLLOW / FADE. Map each token to the side that buys it.
  const v1SideFor = (token: Token): StakeSide => sideForToken(token, market.agentPick) as StakeSide;
  const v2SideFor = (token: Token): PositionSide => (sideForToken(token, market.agentPick) === 0 ? 'FOLLOW' : 'FADE');

  const categoryLabels: string[] =
    market.category === 'football'
      ? ['TACTICAL ANALYSIS', 'FORM & FITNESS', 'HISTORICAL DATA', 'ODDS MOVEMENT']
      : ['ON-CHAIN METRICS', 'ORDER BOOK FLOW', 'SENTIMENT ANALYSIS', 'MACRO FACTORS'];

  const followStakeRaw = (followRaw as bigint) || 0n;
  const fadeStakeRaw = (fadeRaw as bigint) || 0n;
  const v2YesBalance = (v2YesBalanceRaw as bigint) || 0n;
  const v2NoBalance = (v2NoBalanceRaw as bigint) || 0n;
  const v2ProtocolFeeBps = typeof v2ProtocolFeeBpsRaw === 'number' ? v2ProtocolFeeBpsRaw : Number(v2ProtocolFeeBpsRaw ?? 0);
  const v2LpFeeBps = typeof v2LpFeeBpsRaw === 'number' ? v2LpFeeBpsRaw : Number(v2LpFeeBpsRaw ?? 0);
  const isClaimed = (claimedRaw as boolean) || false;
  const resolved = liveMarket?.resolved ?? market.resolved;
  // market.outcome is the product label (FOLLOW = AI's pick won). V2 claims need the
  // real question result (1 = YES, 2 = NO), so convert back using the AI's pick.
  const productOutcome = market.outcome === 'FOLLOW' ? 1 : market.outcome === 'FADE' ? 2 : 0;
  const v2QuestionOutcome = questionOutcome(productOutcome, isFollowAi);
  const outcome = liveMarket?.outcome ?? (isV2 ? v2QuestionOutcome : productOutcome);
  // V2 outcome is the question result (1 = YES). V1 outcome 1 means the follow side (the AI's pick) won.
  const yesWon = isV2 ? outcome === 1 : (outcome === 1) === isFollowAi;
  const winningLabel = `${yesWon ? 'YES' : 'NO'} WON`;

  const now = useGlobalTime();
  const isPending = !resolved && (market.status === 'PENDING_RESOLUTION' || market.resolutionTime <= now);
  const isClosed = !resolved && !isPending && market.status === 'CLOSED';
  const isOpen = !resolved && !isPending && !isClosed;
  const timeframe = getTimeframe(market.marketId);
  // V2.1 markets stop trading at their cutoff (or when closed early); V2 markets have no cutoff.
  const v21Status = market.proof?.tradingCutoff
    ? tradingStatus({
      closeTime: market.resolutionTime, tradingCutoff: market.proof.tradingCutoff,
      closedEarlyAt: market.proof.closedEarlyAt ?? null, nowSec: now,
    })
    : null;

  let userWon = false;
  let payout = 0;
  if (resolved) {
    if (isV2) {
      if (outcome === 1 && v2YesBalance > 0n) {
        userWon = true;
        payout = toHumanUsdcNumber(v2YesBalance);
      } else if (outcome === 2 && v2NoBalance > 0n) {
        userWon = true;
        payout = toHumanUsdcNumber(v2NoBalance);
      }
    } else if (outcome === 1 && followStakeRaw > 0n) {
      userWon = true;
      payout = toHumanUsdcNumber(calculateParimutuelPayoutRaw({
        stakeRaw: followStakeRaw,
        winningPoolRaw: followPoolRaw,
        losingPoolRaw: fadePoolRaw,
      }));
    } else if (outcome === 2 && fadeStakeRaw > 0n) {
      userWon = true;
      payout = toHumanUsdcNumber(calculateParimutuelPayoutRaw({
        stakeRaw: fadeStakeRaw,
        winningPoolRaw: fadePoolRaw,
        losingPoolRaw: followPoolRaw,
      }));
    }
  }
  const refundable = resolved
    && outcome === 0
    && (isV2 ? v2YesBalance + v2NoBalance > 0n : CANCELLATION_REFUNDS_ENABLED && followStakeRaw + fadeStakeRaw > 0n);
  if (refundable) {
    payout = isV2
      ? toHumanUsdcNumber((v2YesBalance + v2NoBalance) / 2n)
      : toHumanUsdcNumber(followStakeRaw + fadeStakeRaw);
  }

  const handleClaim = async () => {
    if (usingAccount) { toast('Claim from your Portfolio page.'); return; }
    if (!walletClient || !publicClient || !address) return;
    const toastId = toast.loading('Waiting for wallet confirmation…');
    try {
      setIsClaiming(true);
      if (isV2) {
        if (!v2MarketAddress) throw new Error('V2 market contract address is not indexed yet.');
        const functionName = refundable ? 'redeemVoided' : 'redeemWinning';
        const args = refundable
          ? [v2YesBalance, v2NoBalance, address] as const
          : [outcome === 1 ? v2YesBalance : v2NoBalance, address] as const;
        const { request } = await publicClient.simulateContract({
          account: address,
          address: v2MarketAddress,
          abi: ARCSIGNAL_MARKET_V2_ABI,
          functionName,
          args,
        });
        const hash = await walletClient.writeContract(request);
        toast.loading('Finalizing on Arc…', { id: toastId });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status !== 'success' || receipt.to?.toLowerCase() !== v2MarketAddress.toLowerCase()) {
          throw new Error('V2 redemption transaction was not finalized successfully on Probex.');
        }
        toast.success(refundable ? 'V2 refund claimed!' : 'V2 winnings claimed!', { id: toastId });
        await Promise.all([refetchV2YesBalance(), refetchV2NoBalance(), refetchV2Reserves()]);
        return;
      }

      const { request } = await publicClient.simulateContract({
        account: address,
        address: ARCSIGNAL_ADDRESS,
        abi: ARCSIGNAL_ABI,
        functionName: 'claimWinnings',
        args: [market.marketId],
      });
      const hash = await walletClient.writeContract(request);
      toast.loading('Finalizing on Arc…', { id: toastId });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success' || receipt.to?.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) {
        throw new Error('Claim transaction was not finalized successfully on Probex.');
      }
      const hasMatchingClaimEvent = receipt.logs.some((log) => {
        if (log.address.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) return false;
        try {
          const decoded = decodeEventLog({ abi: ARCSIGNAL_ABI, data: log.data, topics: log.topics });
          if (decoded.eventName !== 'Claimed' && decoded.eventName !== 'Refunded') return false;
          const args = decoded.args as { marketId: string; user: string; amount: bigint };
          return args.marketId === market.marketId
            && args.user.toLowerCase() === address.toLowerCase()
            && args.amount > 0n;
        } catch {
          return false;
        }
      });
      if (!hasMatchingClaimEvent) {
        throw new Error('The finalized transaction did not contain the expected Probex claim event.');
      }
      toast.success(refundable ? 'Stake refunded!' : 'Winnings claimed!', { id: toastId });
      await Promise.all([refetchMarket(), refetchFollow(), refetchFade(), refetchClaimed()]);
    } catch (err: unknown) {
      console.error('Claim failed:', err);
      const errMsg = err instanceof Error ? err.message : 'Unknown error';
      toast.error('Claim failed: ' + errMsg, { id: toastId });
    } finally {
      setIsClaiming(false);
    }
  };

  // Status mapping
  let statusLabel = 'OPEN';
  let statusBadgeClass = 'border-[#4FDBC8]/40 bg-[#4FDBC8]/10 text-[#4FDBC8]';
  let statusAlertMessage = '';

  if (resolved) {
    if (outcome === 0) {
      statusLabel = 'CANCELLED';
      statusBadgeClass = 'border-[#B0ABB5]/40 bg-[#B0ABB5]/10 text-[#B0ABB5]';
      statusAlertMessage = CANCELLATION_REFUNDS_ENABLED
        ? 'This market was cancelled. Participants can claim their original stakes as refunds.'
        : 'This legacy market was cancelled. This deployed contract has no participant refund method.';
    } else {
      statusLabel = 'RESOLVED';
      statusBadgeClass = 'border-[#DDB7FF]/40 bg-[#DDB7FF]/10 text-[#DDB7FF]';
      statusAlertMessage = `Market settlement verified on-chain. Outcome: ${winningLabel}.`;
    }
  } else if (isPending) {
    statusLabel = 'PENDING RESOLUTION';
    statusBadgeClass = 'border-[#F2C66D]/40 bg-[#F2C66D]/10 text-[#F2C66D]';
    statusAlertMessage = 'Countdown expired — awaiting oracle resolution. Trading is disabled until settlement is recorded.';
  } else if (isClosed) {
    statusLabel = 'CLOSED';
    statusBadgeClass = 'border-[#F2C66D]/40 bg-[#F2C66D]/10 text-[#F2C66D]';
    statusAlertMessage = 'Market closed for trading — awaiting resolution.';
  }


  return (
    <div className={`${tradingDesign} flex min-h-screen bg-[#131313] text-[#F1EEF4]`}>

      {/* Main Content Area */}
      <PageContainer padded={false} className="min-h-screen pt-6 pb-20 md:pb-12 flex-1 min-w-0">
        <div className="max-w-[1400px] mx-auto w-full px-4 sm:px-6 lg:px-8 space-y-6">

          {/* ── 1. COMPACT BREADCRUMBS ── */}
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-2 font-mono text-xs text-[#B0ABB5] pt-1">
            <Link href="/markets" className="hover:text-[#DDB7FF] transition-colors">
              Markets
            </Link>
            <ChevronRight size={13} className="text-[#403947]" />
            <span className="uppercase text-[#F1EEF4] font-medium">{market.category}</span>
            {timeframe && (
              <>
                <ChevronRight size={13} className="text-[#403947]" />
                <span className="uppercase text-[#B0ABB5]">{timeframe}</span>
              </>
            )}
            <ChevronRight size={13} className="text-[#403947]" />
            <span className="text-[#DDB7FF] truncate max-w-[200px] sm:max-w-xs md:max-w-md">
              {market.title}
            </span>
          </nav>

          {archivedNote ? (
            <div role="note" className="rounded-xl border border-[#f3a6c8]/30 bg-[#f3a6c8]/10 px-4 py-3 text-sm text-[#f3a6c8]">
              {archivedNote}
            </div>
          ) : null}

          {/* ── 2. STATUS ALERT BANNER (If Pending / Resolved / Cancelled) ── */}
          {statusAlertMessage && (
            <div
              className={`p-4 rounded-xl border flex items-start gap-3 transition-colors ${
                resolved
                  ? outcome === 0
                    ? 'bg-[#FFB4AB]/5 border-[#FFB4AB]/30 text-[#F1EEF4]'
                    : 'bg-[#DDB7FF]/10 border-[#DDB7FF]/30 text-[#F1EEF4]'
                  : isPending
                  ? 'bg-[#F2C66D]/10 border-[#F2C66D]/30 text-[#F2C66D]'
                  : 'bg-[#1C1B1B] border-[#403947] text-[#B0ABB5]'
              }`}
            >
              {resolved && outcome === 0 ? (
                <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[#FFB4AB]" />
              ) : (
                <ShieldCheck size={18} className="mt-0.5 shrink-0 text-[#DDB7FF]" />
              )}
              <div className="font-sans text-xs">
                <p className="font-mono text-xs font-bold uppercase tracking-wider text-[#F1EEF4]">
                  Market Status: {statusLabel}
                </p>
                <p className="text-[#B0ABB5] mt-0.5 leading-relaxed">
                  {statusAlertMessage}
                </p>
              </div>
            </div>
          )}

          {/* ── 3. HEADER HERO PANEL ── */}
          <header className="rounded-2xl border border-[#403947] bg-[#1C1B1B] p-6 lg:p-8 space-y-6 shadow-md">
            {/* Meta Row */}
            <div className="flex flex-wrap items-center justify-between gap-3 font-mono text-xs">
              <div className="flex items-center gap-2">
                <span className="rounded px-2.5 py-1 font-bold uppercase tracking-wider text-[#DDB7FF] bg-[#DDB7FF]/10 border border-[#DDB7FF]/20">
                  {market.category}
                </span>
                <span className={`rounded px-2.5 py-1 font-bold uppercase tracking-wider ${isV2 ? 'text-[#4FDBC8] bg-[#4FDBC8]/10 border border-[#4FDBC8]/20' : 'text-[#B0ABB5] bg-[#252229] border border-[#403947]'}`}>
                  {versionBadge(isV2, market.proof?.tradingCutoff)}
                </span>
                {timeframe && (
                  <span className="rounded px-2.5 py-1 font-medium uppercase tracking-wider text-[#B0ABB5] bg-[#252229] border border-[#403947]">
                    {timeframe} Timeframe
                  </span>
                )}
                <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-bold uppercase tracking-wider ${statusBadgeClass}`}>
                  <span className={`w-2 h-2 rounded-full ${isOpen ? 'bg-[#4FDBC8] animate-pulse' : 'bg-current'}`} />
                  {statusLabel}
                </span>
              </div>

              {/* Countdown / Status Indicator */}
              <div className="flex items-center gap-2 text-xs text-[#B0ABB5] font-sans">
                <Clock size={15} className="text-[#B0ABB5]" />
                <span className="font-mono tabular-nums text-xs">
                  {resolved ? (
                    'Settlement Complete'
                  ) : isPending ? (
                    'Awaiting Oracle Resolution'
                  ) : (
                    <>Closes in <CountdownTimer resolutionTime={market.resolutionTime} resolved={false} /></>
                  )}
                </span>
              </div>
            </div>

            {/* Market Question Heading (28px desktop, 22px mobile) */}
            <h1 className="font-display text-[22px] leading-[30px] sm:text-[28px] sm:leading-[36px] font-bold text-[#F1EEF4] tracking-tight">
              {market.title}
            </h1>

            {/* Key Metrics Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-5 border-t border-[#403947]/70 font-mono">
              {/* AI pick */}
              <div className="space-y-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[#B0ABB5] font-sans block">
                  AI pick
                </span>
                <p className="text-xl sm:text-2xl font-bold text-[#DDB7FF] flex items-center gap-1.5 tracking-tight">
                  <Sparkles size={18} className="shrink-0" />
                  <span>{aiPick ?? 'No forecast'}</span>
                </p>
                {aiPick && market.agreement ? (
                  <p className="font-sans text-xs text-[#B0ABB5]">
                    {agreementLabel(market.agreement)}
                    {familyLabel(market.agreement) ? ` · ${familyLabel(market.agreement)}` : ''}
                  </p>
                ) : null}
              </div>

              {/* AI forecast (the model's YES probability) */}
              <div className="space-y-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[#B0ABB5] font-sans block">
                  AI forecast
                </span>
                <p className="text-xl sm:text-2xl font-bold text-[#F1EEF4] tabular-nums tracking-tight">
                  {forecastDisplay ? forecastDisplay.text : '—'}
                </p>
              </div>

              {/* Market price (V2) or pool share (V1) */}
              <div className="space-y-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[#B0ABB5] font-sans block">
                  {isV2 ? 'Market price' : 'Pool share'}
                </span>
                <p className="text-base sm:text-lg font-bold text-[#F1EEF4] tabular-nums tracking-tight">
                  {priceModel.display ? priceModel.display.text : priceModel.status === 'loading' ? 'Loading…' : 'No stakes yet'}
                </p>
              </div>

              {/* Total Liquidity */}
              <div className="space-y-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[#B0ABB5] font-sans block">
                  Liquidity
                </span>
                <p
                  className="text-xl sm:text-2xl font-bold text-[#F1EEF4] tabular-nums tracking-tight"
                  title={isV2 ? 'USDC held by this market' : undefined}
                >
                  {formatMarketDetailUSDC(liquidityUsdc)}
                </p>
              </div>
            </div>
          </header>

          {/* ── 4. TWO-COLUMN WORKSPACE (1440px / 768px / 390px responsive) ── */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">

            {/* Left Column: Research, Pool Snapshot, Timeline, Analysis (8 cols) */}
            <div className="lg:col-span-8 space-y-6">

              <TrendingBadge trend={market.trend} />
              {oddsVenues.length > 1 ? <OddsGapBadge venues={oddsVenues} /> : null}
              {isV2 ? <PriceMoveNote marketId={market.marketId} /> : null}

              {/* Pool Snapshot & Probability Visualizer */}
              <MarketProbabilityChart
                model={priceModel}
                aiPick={aiPick}
                forecastYes={forecastYes}
                confidence={aiPick ? market.confidence : null}
                openedAt={market.resolution_timestamp ? market.resolution_timestamp - 86400 : undefined}
                resolutionTime={market.resolutionTime}
                marketId={market.marketId}
                totalLiquidity={liquidityUsdc}
              />

              {/* Lifecycle Progression Timeline */}
              <MarketTimeline
                resolutionTime={market.resolutionTime}
                resolved={resolved}
                outcome={market.outcome}
                status={market.status}
                openedAt={market.resolution_timestamp ? market.resolution_timestamp - 86400 : undefined}
                tradingCutoff={market.proof?.tradingCutoff ?? undefined}
                livenessSeconds={market.proof?.liveness}
              />

              <div className="flex justify-end">
                <ShareOnX
                  marketId={market.marketId}
                  question={market.title}
                  aiPick={aiPick}
                  aiConfidence={aiPick && typeof market.confidence === 'number' ? market.confidence : null}
                  marketYes={v2YesProb}
                />
              </div>

              {!isOpen ? <EvidencePack marketId={market.marketId} /> : null}

              {isV2 && !isOpen && v2MarketAddress && process.env.NEXT_PUBLIC_V2_SETTLEMENT_LIVE === 'true' ? (
                <SettlementStatus
                  marketAddress={v2MarketAddress}
                  onChange={() => void Promise.all([refetchV2YesBalance(), refetchV2NoBalance(), refetchV2Reserves()])}
                />
              ) : null}

              {xIntent ? <XIntentPanel marketId={market.marketId} intent={xIntent} marketYes={v2YesProb} aiYes={forecastYes} /> : null}

              {/* Research, Analysis & Settlement Section */}
              <ResolutionCard
                isV2={isV2}
                settlementLive={isV2 ? process.env.NEXT_PUBLIC_V2_SETTLEMENT_LIVE === 'true' : undefined}
                singleOperator={process.env.NEXT_PUBLIC_V2_SINGLE_OPERATOR === 'true'}
                arbiterMultisig={process.env.NEXT_PUBLIC_V2_ARBITER_MULTISIG === 'true'}
                category={market.category}
                question={market.title}
                closesAt={market.resolutionTime}
                resolutionSource={market.resolution_source}
                livenessSeconds={market.proof?.liveness}
                voidAfterSeconds={market.proof?.voidAfter ? market.proof.voidAfter - market.resolutionTime : null}
                externalSource={market.proof?.externalSettlement?.source}
                intentSource={intentSource?.name}
                intentSourceUrl={intentSource?.url}
              />
              <SignalIntelligence
                marketId={market.marketId}
                initialSignals={initialSignals}
                initialCoverage={signalCoverage}
                marketYesProbability={v2YesProb}
              />
              {process.env.NEXT_PUBLIC_ENABLE_ASK_GROK === 'true' ? <AskGrok marketId={market.marketId} yesPrice={v2YesProb} /> : null}
              <section className="rounded-2xl border border-[#403947] bg-[#1C1B1B] p-5 lg:p-6 space-y-5 shadow-sm">

                {/* Navigation Tabs */}
                <div className="flex items-center gap-2 border-b border-[#403947]/70 pb-3 font-sans">
                  <button
                    onClick={() => setActiveTab('analysis')}
                    className={`min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-2 ${
                      activeTab === 'analysis'
                        ? 'bg-[#DDB7FF] text-[#240B35]'
                        : 'text-[#B0ABB5] hover:text-[#F1EEF4] hover:bg-[#252229]'
                    }`}
                  >
                    <Brain size={15} /> AI Analysis
                  </button>
                  <button
                    onClick={() => setActiveTab('rules')}
                    className={`min-h-[44px] px-4 py-2 rounded-lg text-xs font-bold transition-all flex items-center gap-2 ${
                      activeTab === 'rules'
                        ? 'bg-[#DDB7FF] text-[#240B35]'
                        : 'text-[#B0ABB5] hover:text-[#F1EEF4] hover:bg-[#252229]'
                    }`}
                  >
                    <Gavel size={15} /> Settlement Rules
                  </button>
                </div>

                {/* Tab: AI Analysis */}
                {activeTab === 'analysis' && (
                  <div className="space-y-6 font-sans">
                    {/* Executive Summary */}
                    {market.summary && (
                      <div className="space-y-2">
                        <h3 className="font-display text-[16px] leading-[24px] font-bold uppercase tracking-wider text-[#DDB7FF] flex items-center gap-2">
                          <FileText size={16} /> Executive Hypothesis
                        </h3>
                        <p className="text-sm text-[#F1EEF4]/90 leading-[1.65] bg-[#252229] p-4 rounded-xl border border-[#403947]">
                          {market.summary}
                        </p>
                      </div>
                    )}

                    {/* Bull / Bear Cases */}
                    {(market.bull_case || market.bear_case) && (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        {market.bull_case && (
                          <div className="p-4 rounded-xl border border-[#4FDBC8]/30 bg-[#4FDBC8]/5 space-y-2">
                            <h4 className="font-mono text-xs font-bold text-[#4FDBC8] uppercase tracking-wider flex items-center gap-1.5">
                              <TrendingUp size={15} /> Bull Case
                            </h4>
                            <p className="text-xs sm:text-[13px] text-[#F1EEF4]/90 leading-[1.6]">
                              {market.bull_case}
                            </p>
                          </div>
                        )}
                        {market.bear_case && (
                          <div className="p-4 rounded-xl border border-[#F3A6C8]/30 bg-[#F3A6C8]/5 space-y-2">
                            <h4 className="font-mono text-xs font-bold text-[#F3A6C8] uppercase tracking-wider flex items-center gap-1.5">
                              <TrendingDown size={15} /> Bear Case
                            </h4>
                            <p className="text-xs sm:text-[13px] text-[#F1EEF4]/90 leading-[1.6]">
                              {market.bear_case}
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Key Conviction Factors */}
                    {market.keyFactors && market.keyFactors.length > 0 && (
                      <div className="space-y-2">
                        <h3 className="font-display text-[16px] leading-[24px] font-bold text-[#F1EEF4]">
                          Key Conviction Factors
                        </h3>
                        <div className="space-y-2">
                          {market.keyFactors.map((factor, i) => (
                            <div
                              key={i}
                              className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 rounded-xl bg-[#252229] border border-[#403947] gap-2"
                            >
                              <div className="flex items-center gap-2.5">
                                <span className="text-[10px] font-bold font-mono uppercase px-2 py-0.5 rounded bg-[#403947] text-[#DDB7FF]">
                                  {categoryLabels[i] || `FACTOR ${i + 1}`}
                                </span>
                                <span className="text-xs sm:text-[13px] text-[#F1EEF4]">{factor}</span>
                              </div>
                              <span className="text-[11px] font-bold text-[#4FDBC8] font-mono shrink-0 self-end sm:self-auto">
                                STRENGTH: HIGH
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Data Ingestion Sources */}
                    <div className="space-y-2">
                      <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[#B0ABB5]">
                        Data Ingestion Feeds & Oracles
                      </h3>
                      <div className="flex flex-wrap gap-2 font-mono">
                        {market.data_sources && market.data_sources.length > 0 ? (
                          market.data_sources.map((src, i) => (
                            <span
                              key={i}
                              className="px-3 py-1.5 rounded-lg bg-[#252229] border border-[#403947] text-xs text-[#F1EEF4]"
                            >
                              {src}
                            </span>
                          ))
                        ) : (
                          <span className="px-3 py-1.5 rounded-lg bg-[#252229] border border-[#403947] text-xs text-[#F1EEF4]">
                            {intentSource ? intentSource.name : market.category === 'football' ? 'API-Football Live Oracle' : 'CoinGecko Live Price Feed'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Tab: Settlement Rules */}
                {activeTab === 'rules' && (
                  <div className="space-y-6 font-sans">
                    <div className="space-y-2">
                      <h3 className="font-display text-[16px] leading-[24px] font-bold text-[#DDB7FF] flex items-center gap-2">
                        <Gavel size={16} /> Official Resolution Clause
                      </h3>
                      <div className="bg-[#252229] p-4 rounded-xl border border-[#403947] text-xs sm:text-[13px] text-[#F1EEF4] leading-[1.7] space-y-2">
                        <p>
                          {isV2
                            ? market.proof?.externalSettlement
                              ? `This V2 market mirrors ${market.proof.externalSettlement.source} market ${market.proof.externalSettlement.externalMarketId}. The source URL and resolution-source commitment are recorded for proof-first review; YES/NO payouts still follow the final V2 oracle result.`
                              : `This V2 market is governed by category policy ${market.proof?.categoryId}.${market.proof?.categoryVersion}, oracle policy ${market.proof?.oraclePolicyId}.${market.proof?.oraclePolicyVersion}, and the resolution-source commitment stored on-chain. YES/NO token settlement follows the final oracle result.`
                            : market.category === 'crypto'
                            ? `The owner resolver verifies the configured market-data observation after the cutoff time. The question result is YES when the stated threshold condition is met and NO otherwise. YES shares win on a YES result and NO shares on a NO result. (On chain this V1 contract records the sides as Follow = ${followToken}, Fade = ${followToken === 'YES' ? 'NO' : 'YES'}.)`
                            : `The owner resolver checks the exact API-Football fixture recorded when this market was created. The question result uses the final 90-minute plus stoppage-time score. YES shares win on a YES result and NO shares on a NO result. (On chain this V1 contract records the sides as Follow = ${followToken}, Fade = ${followToken === 'YES' ? 'NO' : 'YES'}.)`}
                        </p>
                        <p className="text-xs text-[#B0ABB5] border-t border-[#403947]/60 pt-2 font-mono">
                          Expected Oracle Source: <strong className="text-[#F1EEF4] font-sans">{intentSource?.name || market.resolution_source || (market.category === 'football' ? 'API-Football' : 'CoinGecko / Binance')}</strong>
                        </p>
                      </div>
                    </div>

                    {isV2 && market.proof && (
                      <div className="space-y-2">
                        <h3 className="font-display text-[16px] leading-[24px] font-bold text-[#DDB7FF] flex items-center gap-2">
                          <ShieldCheck size={16} /> V2 Proof Commitments
                        </h3>
                        <dl className="grid sm:grid-cols-2 gap-3 rounded-xl border border-[#403947] bg-[#252229] p-4 text-xs font-mono">
                          <div><dt className="text-[#B0ABB5] font-sans">Category Policy</dt><dd className="mt-1 text-[#F1EEF4]">{market.proof.categoryId}.{market.proof.categoryVersion}</dd></div>
                          <div><dt className="text-[#B0ABB5] font-sans">Oracle Policy</dt><dd className="mt-1 text-[#F1EEF4]">{market.proof.oraclePolicyId}.{market.proof.oraclePolicyVersion}</dd></div>
                          <div><dt className="text-[#B0ABB5] font-sans">State</dt><dd className="mt-1 text-[#F1EEF4]">{market.status} / {market.proof.oracleState}</dd></div>
                          <div><dt className="text-[#B0ABB5] font-sans">Dispute Window</dt><dd className="mt-1 text-[#F1EEF4]">{market.proof.liveness ? `${Math.round(market.proof.liveness / 60)} min` : 'Not indexed'}</dd></div>
                          <div><dt className="text-[#B0ABB5] font-sans">Final Result</dt><dd className="mt-1 text-[#F1EEF4]">{market.outcome ?? 'Pending'}</dd></div>
                          <div><dt className="text-[#B0ABB5] font-sans">Indexed Through</dt><dd className="mt-1 text-[#F1EEF4]">{market.proof.indexedThroughBlock ?? 'Pending'}</dd></div>
                          <div className="sm:col-span-2"><dt className="text-[#B0ABB5] font-sans">Resolution Source Commitment</dt><dd className="mt-1 text-[#F1EEF4] break-all">{market.proof.resolutionSourceHash}</dd></div>
                          <div className="sm:col-span-2"><dt className="text-[#B0ABB5] font-sans">Terms Hash</dt><dd className="mt-1 text-[#F1EEF4] break-all">{market.proof.termsHash}</dd></div>
                          <div className="sm:col-span-2"><dt className="text-[#B0ABB5] font-sans">Ancillary Data Hash</dt><dd className="mt-1 text-[#F1EEF4] break-all">{market.proof.ancillaryDataHash}</dd></div>
                          {market.proof.externalSettlement && (
                            <>
                              <div><dt className="text-[#B0ABB5] font-sans">External Source</dt><dd className="mt-1 text-[#F1EEF4] uppercase">{market.proof.externalSettlement.source}</dd></div>
                              <div><dt className="text-[#B0ABB5] font-sans">External Status</dt><dd className="mt-1 text-[#F1EEF4]">{market.proof.externalSettlement.status}</dd></div>
                              <div className="sm:col-span-2"><dt className="text-[#B0ABB5] font-sans">Source URL</dt><dd className="mt-1 break-all"><a href={market.proof.externalSettlement.sourceUrl} target="_blank" rel="noreferrer" className="text-[#DDB7FF] underline">{market.proof.externalSettlement.sourceUrl}</a></dd></div>
                              <div><dt className="text-[#B0ABB5] font-sans">Source Result</dt><dd className="mt-1 text-[#F1EEF4]">{market.proof.externalSettlement.sourceOutcome ?? 'Pending or not reported'}</dd></div>
                              <div><dt className="text-[#B0ABB5] font-sans">Source Checked</dt><dd className="mt-1 text-[#F1EEF4]">{market.proof.externalSettlement.sourceOutcomeObservedAt ? new Date(market.proof.externalSettlement.sourceOutcomeObservedAt).toLocaleString() : 'Pending'}</dd></div>
                            </>
                          )}
                        </dl>
                      </div>
                    )}

                    {resolved && (
                      <div className="space-y-2">
                        <h3 className="font-display text-[16px] leading-[24px] font-bold text-[#DDB7FF] flex items-center gap-2">
                          <ShieldCheck size={16} /> Recorded Settlement Evidence
                        </h3>
                        {resolutionEvidence ? (
                          <dl className="grid sm:grid-cols-2 gap-3 rounded-xl border border-[#403947] bg-[#252229] p-4 text-xs font-mono">
                            <div><dt className="text-[#B0ABB5] font-sans">Provider</dt><dd className="mt-1 text-[#F1EEF4] break-words">{resolutionEvidence.provider || 'Not recorded'}</dd></div>
                            <div><dt className="text-[#B0ABB5] font-sans">Observed Value</dt><dd className="mt-1 text-[#F1EEF4] break-words">{resolutionEvidence.observedValue || 'Not recorded'}</dd></div>
                            <div><dt className="text-[#B0ABB5] font-sans">AI Prediction</dt><dd className="mt-1 text-[#F1EEF4]">{resolutionEvidence.prediction || 'Not recorded'}</dd></div>
                            <div><dt className="text-[#B0ABB5] font-sans">Question Result</dt><dd className="mt-1 text-[#F1EEF4]">{resolutionEvidence.questionResult || 'Not recorded'}</dd></div>
                            <div className="sm:col-span-2"><dt className="text-[#B0ABB5] font-sans">Resolution Decision</dt><dd className="mt-1 text-[#F1EEF4] break-words">{resolutionEvidence.decisionReason || 'Authoritative on-chain settlement.'}</dd></div>
                            <div><dt className="text-[#B0ABB5] font-sans">Observed At</dt><dd className="mt-1 text-[#F1EEF4]">{resolutionEvidence.observedAt ? new Date(resolutionEvidence.observedAt).toLocaleString() : 'Not recorded'}</dd></div>
                            <div><dt className="text-[#B0ABB5] font-sans">Recorded At</dt><dd className="mt-1 text-[#F1EEF4]">{new Date(resolutionEvidence.recordedAt).toLocaleString()}</dd></div>
                            {resolutionEvidence.transactionHash && (
                              <div className="sm:col-span-2">
                                <Link href={`/transaction/${resolutionEvidence.transactionHash}`} className="inline-flex min-h-[44px] items-center gap-2 text-[#DDB7FF] hover:underline font-sans">
                                  <ExternalLink size={14} /> Verify resolution transaction on-chain
                                </Link>
                              </div>
                            )}
                          </dl>
                        ) : (
                          <p className="rounded-xl border border-[#403947] bg-[#252229] p-4 text-xs text-[#B0ABB5]">
                            No structured off-chain evidence record is stored for this settlement. The on-chain outcome remains authoritative.
                          </p>
                        )}
                      </div>
                    )}

                    {/* Blockchain Contract Transparency */}
                    <div className="space-y-3">
                      <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-[#B0ABB5]">
                        Smart Contract Specifications
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <div className="p-3.5 rounded-xl bg-[#252229] border border-[#403947] space-y-1">
                          <span className="font-mono text-[11px] text-[#B0ABB5] uppercase tracking-wider block">
                            Contract Address
                          </span>
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-[#F1EEF4] truncate max-w-[180px]">
                              {isV2 ? market.proof?.marketAddress : ARCSIGNAL_ADDRESS}
                            </span>
                            <Link href="/docs" className="text-[#DDB7FF] hover:underline">
                              Docs
                            </Link>
                          </div>
                        </div>

                        <div className="p-3.5 rounded-xl bg-[#252229] border border-[#403947] space-y-1">
                          <span className="font-mono text-[11px] text-[#B0ABB5] uppercase tracking-wider block">
                            Protocol Trading Fee
                          </span>
                          <span className="font-mono text-[#4FDBC8] font-bold">
                            {isV2 ? `${((v2ProtocolFeeBps + v2LpFeeBps) / 100).toFixed(2)}% total AMM fee` : '0.00 USDC (0%)'}
                          </span>
                          <p className="font-mono text-[11px] text-[#B0ABB5]">
                            {isV2 ? `Fee version ${market.proof?.feeVersion ?? 'not indexed'}: ${v2ProtocolFeeBps} bps protocol + ${v2LpFeeBps} bps LP.` : 'No protocol fee charged by the deployed contract.'}
                          </p>
                        </div>
                        {isV2 && market.proof && (
                          <>
                            <div className="p-3.5 rounded-xl bg-[#252229] border border-[#403947] space-y-1">
                              <span className="font-mono text-[11px] text-[#B0ABB5] uppercase tracking-wider block">AMM</span>
                              <span className="font-mono text-[#F1EEF4] break-all">{market.proof.ammAddress}</span>
                            </div>
                            <div className="p-3.5 rounded-xl bg-[#252229] border border-[#403947] space-y-1">
                              <span className="font-mono text-[11px] text-[#B0ABB5] uppercase tracking-wider block">YES / NO Tokens</span>
                              <span className="font-mono text-[#F1EEF4] break-all">{market.proof.yesTokenAddress}</span>
                              <span className="font-mono text-[#F1EEF4] break-all block">{market.proof.noTokenAddress}</span>
                            </div>
                            <div className="p-3.5 rounded-xl bg-[#252229] border border-[#403947] space-y-1">
                              <span className="font-mono text-[11px] text-[#B0ABB5] uppercase tracking-wider block">AMM Reserves</span>
                              <span className="font-mono text-[#4FDBC8] block">YES {formatMarketDetailUSDC(toHumanUsdcNumber(v2Reserves?.[0] ?? 0n))}</span>
                              <span className="font-mono text-[#F3A6C8] block">NO {formatMarketDetailUSDC(toHumanUsdcNumber(v2Reserves?.[1] ?? 0n))}</span>
                            </div>
                            <div className="p-3.5 rounded-xl bg-[#252229] border border-[#403947] space-y-1">
                              <span className="font-mono text-[11px] text-[#B0ABB5] uppercase tracking-wider block">Your V2 Position</span>
                              <span className="font-mono text-[#4FDBC8] block">YES {formatMarketDetailUSDC(toHumanUsdcNumber(v2YesBalance))}</span>
                              <span className="font-mono text-[#F3A6C8] block">NO {formatMarketDetailUSDC(toHumanUsdcNumber(v2NoBalance))}</span>
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                )}

              </section>

            </div>

            {/* Right Column: Sticky Trading Action Panel (4 cols) */}
            <aside className="lg:col-span-4 space-y-6 shrink-0 font-sans">

              <div className="rounded-2xl border border-[#403947] bg-[#1C1B1B] p-6 space-y-6 shadow-xl sticky top-24">

                {/* Panel Title & Status */}
                <div className="flex items-center justify-between border-b border-[#403947]/70 pb-4">
                  <div>
                    <h2 className="font-display text-[20px] leading-[26px] font-bold text-[#F1EEF4] tracking-tight">
                      {resolved ? 'Settlement Terminal' : 'Trading Action'}
                    </h2>
                    <p className="text-xs text-[#B0ABB5] mt-0.5">
                      {resolved ? 'View verified outcome & claim winnings' : 'Take a position on this prediction'}
                    </p>
                  </div>
                  <Zap size={18} className="text-[#DDB7FF]" />
                </div>

                {/* Protocol Trading Fee Visible */}
                <div className="flex items-center justify-between rounded-xl border border-[#4FDBC8]/30 bg-[#4FDBC8]/5 px-3 py-2 font-mono text-xs">
                  <span className="text-[#B0ABB5] uppercase tracking-wider font-sans">Protocol Trading Fee</span>
                  <span className="font-bold text-[#4FDBC8]">{isV2 ? `${v2ProtocolFeeBps + v2LpFeeBps} bps` : '0% (No Fee)'}</span>
                </div>

                {/* Market price (V2) or pool share (V1), labeled by kind */}
                <PriceBar model={priceModel} />
                {!isV2 && totalPool > 0 && (
                  <div className="flex items-center justify-between font-mono text-xs text-[#B0ABB5] tabular-nums">
                    <span>YES side {formatMarketDetailUSDC(yesPoolHuman)}</span>
                    <span>NO side {formatMarketDetailUSDC(noPoolHuman)}</span>
                  </div>
                )}

                {/* Payout per winning token: V1 pool estimate, V2 1 USDC per share */}
                <PayoutCards model={priceModel} />
                <TradingWindowNote status={v21Status} />

                {/* Active Trading Controls or Claim Section */}
                {isOpen && !isV2 ? (
                  <div className="space-y-4 pt-1">
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() => setStakeModalSide(v1SideFor('YES'))}
                        className="w-full min-h-[48px] flex items-center justify-between py-3 px-4 rounded-xl border border-[#4FDBC8]/40 bg-[#4FDBC8]/10 hover:bg-[#4FDBC8] text-[#4FDBC8] hover:text-[#131313] font-sans font-bold text-xs transition-all duration-140 active:scale-[0.98] shadow-md group"
                      >
                        <div className="flex items-center gap-2">
                          <CheckCircle2 size={18} />
                          <span>{buyYes.label}</span>
                          {buyYes.hint && <span className="font-normal opacity-80">({buyYes.hint.toLowerCase()})</span>}
                        </div>
                        
                      </button>
                      <button
                        type="button"
                        onClick={() => setStakeModalSide(v1SideFor('NO'))}
                        className="w-full min-h-[48px] flex items-center justify-between py-3 px-4 rounded-xl border border-[#F3A6C8]/40 bg-[#F3A6C8]/10 hover:bg-[#F3A6C8] text-[#F3A6C8] hover:text-[#240B35] font-sans font-bold text-xs transition-all duration-140 active:scale-[0.98] shadow-md group"
                      >
                        <div className="flex items-center gap-2">
                          <XCircle size={18} />
                          <span>{buyNo.label}</span>
                          {buyNo.hint && <span className="font-normal opacity-80">({buyNo.hint.toLowerCase()})</span>}
                        </div>
                        
                      </button>
                    </div>

                    <div className="p-3.5 rounded-xl bg-[#252229] border border-[#403947] text-xs text-[#B0ABB5] leading-relaxed space-y-1">
                      <p>Buy YES if you think the answer is yes, Buy NO if not.{aiPick ? ` The AI picked ${aiPick}.` : ''}</p>
                      <p>Winners split the pool, so the payout is an estimate until the market closes.</p>
                    </div>
                  </div>
                ) : isOpen && isV2 && (!v21Status || v21Status.open) ? (
                  <div className="space-y-4 pt-1">
                    {aiPick && (
                      <QuickFollowAi
                        aiSideLabel={aiPick}
                        onQuickBet={(limit) => {
                          setQuickBetLimit(limit);
                          setV2TradeSide(v2SideFor(aiPick));
                        }}
                      />
                    )}
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() => { setQuickBetLimit(null); setV2TradeSide(v2SideFor('YES')); }}
                        className="w-full min-h-[48px] flex items-center justify-between py-3 px-4 rounded-xl border border-[#4FDBC8]/40 bg-[#4FDBC8]/10 hover:bg-[#4FDBC8] text-[#4FDBC8] hover:text-[#131313] font-sans font-bold text-xs transition-all duration-140 active:scale-[0.98] shadow-md group"
                      >
                        <div className="flex items-center gap-2">
                          <CheckCircle2 size={18} />
                          <span>{buyYes.label}</span>
                          {buyYes.hint && <span className="font-normal opacity-80">({buyYes.hint.toLowerCase()})</span>}
                        </div>
                        <span className="font-mono text-xs tabular-nums font-bold">{priceModel.tokenPrice('YES') ?? '…'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => { setQuickBetLimit(null); setV2TradeSide(v2SideFor('NO')); }}
                        className="w-full min-h-[48px] flex items-center justify-between py-3 px-4 rounded-xl border border-[#F3A6C8]/40 bg-[#F3A6C8]/10 hover:bg-[#F3A6C8] text-[#F3A6C8] hover:text-[#240B35] font-sans font-bold text-xs transition-all duration-140 active:scale-[0.98] shadow-md group"
                      >
                        <div className="flex items-center gap-2">
                          <XCircle size={18} />
                          <span>{buyNo.label}</span>
                          {buyNo.hint && <span className="font-normal opacity-80">({buyNo.hint.toLowerCase()})</span>}
                        </div>
                        <span className="font-mono text-xs tabular-nums font-bold">{priceModel.tokenPrice('NO') ?? '…'}</span>
                      </button>
                      {address && v2YesBalance + v2NoBalance > 0n && v2MarketAddress && v2AmmAddress ? (
                        <button
                          type="button"
                          onClick={() => setSellOpen(true)}
                          className="w-full min-h-[44px] rounded-xl border border-[#DDB7FF]/40 text-[#DDB7FF] hover:bg-[#DDB7FF]/10 font-sans font-bold text-xs"
                        >
                          Sell your position for USDC
                        </button>
                      ) : null}
                    </div>

                    <div className="p-3.5 rounded-xl bg-[#252229] border border-[#403947] text-xs text-[#B0ABB5] leading-relaxed space-y-1">
                      <p>
                        <strong className="text-[#F1EEF4]">AMM Liquidity:</strong> Instant swaps with continuous AMM pricing and early exit support.
                      </p>
                      <dl className="grid grid-cols-2 gap-2 text-xs font-mono mt-2">
                        <div className="rounded-lg border border-[#403947] bg-[#131313] p-2">
                          <dt className="text-[#B0ABB5] font-sans">YES reserve</dt>
                          <dd className="mt-1 text-[#4FDBC8]">{formatMarketDetailUSDC(toHumanUsdcNumber(v2Reserves?.[0] ?? 0n))}</dd>
                        </div>
                        <div className="rounded-lg border border-[#403947] bg-[#131313] p-2">
                          <dt className="text-[#B0ABB5] font-sans">NO reserve</dt>
                          <dd className="mt-1 text-[#F3A6C8]">{formatMarketDetailUSDC(toHumanUsdcNumber(v2Reserves?.[1] ?? 0n))}</dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                ) : !resolved ? (
                  <div className="p-4 rounded-xl bg-[#252229] border border-[#403947] space-y-2 text-center">
                    <Clock size={24} className="mx-auto text-[#F2C66D]" />
                    <h4 className="font-mono text-xs font-bold text-[#F1EEF4] uppercase tracking-wider">
                      Trading closed
                    </h4>
                    <p className="text-xs text-[#B0ABB5] leading-relaxed">
                      The result has not been recorded yet. If you hold a position, you can claim here once the market settles.
                    </p>
                    {isV2 && address && v2YesBalance > 0n && v2NoBalance > 0n && v2MarketAddress && v2AmmAddress ? (
                      <button
                        type="button"
                        onClick={() => setSellOpen(true)}
                        className="w-full min-h-[44px] rounded-xl border border-[#DDB7FF]/40 text-[#DDB7FF] hover:bg-[#DDB7FF]/10 font-sans font-bold text-xs"
                      >
                        Merge YES + NO back into USDC
                      </button>
                    ) : null}
                  </div>
                ) : (
                  /* Resolved / Claim Section */
                  <div className="space-y-4 pt-1">
                    <div className="p-4 rounded-xl bg-[#252229] border border-[#403947] space-y-2 text-center">
                      <Gavel size={24} className="mx-auto text-[#DDB7FF]" />
                      <h4 className="font-mono text-xs font-bold text-[#F1EEF4] uppercase tracking-wider">
                        Official Outcome Recorded
                      </h4>
                      <p className={`font-mono text-lg font-bold tracking-tight ${
                        outcome === 0 ? 'text-[#F1EEF4]' : yesWon ? 'text-[#4FDBC8]' : 'text-[#F3A6C8]'
                      }`}>
                        {outcome === 0 ? 'CANCELLED / REFUND' : winningLabel}
                      </p>
                    </div>

                    {(userWon || refundable) && !isClaimed && (
                      <button
                        onClick={handleClaim}
                        disabled={isClaiming}
                        className="w-full min-h-[48px] py-3 rounded-xl font-bold text-xs font-mono tracking-wider transition-all disabled:opacity-50 shadow-lg bg-[#DDB7FF] hover:bg-[#DDB7FF]/90 text-[#240B35] flex items-center justify-center gap-2"
                      >
                        {isClaiming
                          ? 'Submitting claim…'
                          : `${refundable ? 'Claim Refund' : 'Claim Winnings'} (${formatMarketDetailUSDC(payout)})`}
                      </button>
                    )}

                    {(userWon || refundable) && isClaimed && (
                      <div className="w-full min-h-[44px] py-3 rounded-xl bg-[#4FDBC8]/10 border border-[#4FDBC8]/30 text-[#4FDBC8] text-center font-bold text-xs font-mono flex items-center justify-center">
                        ✓ {refundable ? 'Refund' : 'Winnings'} Claimed Successfully
                      </div>
                    )}

                    {!userWon && !refundable && (followStakeRaw > 0n || fadeStakeRaw > 0n) && (
                      <div className="w-full min-h-[44px] py-3 rounded-xl bg-[#F3A6C8]/10 border border-[#F3A6C8]/30 text-[#F3A6C8] text-center font-semibold text-xs font-sans flex items-center justify-center">
                        Position Closed (No Winnings)
                      </div>
                    )}

                    {followStakeRaw === 0n && fadeStakeRaw === 0n && (
                      <div className="w-full min-h-[44px] py-3 rounded-xl bg-[#252229] border border-[#403947] text-[#B0ABB5] text-center text-xs font-sans flex items-center justify-center">
                        No active wallet position in this pool
                      </div>
                    )}
                  </div>
                )}

                {/* User's Current Position */}
                {address && (isV2 ? (v2YesBalance > 0n || v2NoBalance > 0n) : (followStakeRaw > 0n || fadeStakeRaw > 0n)) && (
                  <div className="p-3.5 rounded-xl bg-[#252229] border border-[#DDB7FF]/30 space-y-2 font-sans">
                    <span className="font-mono text-[11px] font-bold text-[#DDB7FF] uppercase tracking-wider block">
                      Your Position
                    </span>
                    {isV2 ? (
                      <>
                        {v2YesBalance > 0n && (
                          <div className="flex justify-between text-xs">
                            <span className="text-[#B0ABB5]">YES Position:</span>
                            <strong className="font-mono font-bold text-[#4FDBC8]">
                              {formatMarketDetailUSDC(v2YesBalance)}
                            </strong>
                          </div>
                        )}
                        {v2NoBalance > 0n && (
                          <div className="flex justify-between text-xs">
                            <span className="text-[#B0ABB5]">NO Position:</span>
                            <strong className="font-mono font-bold text-[#F3A6C8]">
                              {formatMarketDetailUSDC(v2NoBalance)}
                            </strong>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="flex justify-between text-xs">
                          <span className="text-[#B0ABB5]">Staked Side:</span>
                          <strong className={`font-mono font-bold ${followStakeRaw > 0n ? 'text-[#4FDBC8]' : 'text-[#F3A6C8]'}`}>
                            {followStakeRaw > 0n ? followToken : followToken === 'YES' ? 'NO' : 'YES'} side
                          </strong>
                        </div>
                        <div className="flex justify-between text-xs">
                          <span className="text-[#B0ABB5]">Amount:</span>
                          <span className="font-mono text-[#F1EEF4] font-bold tabular-nums">
                            {formatMarketDetailUSDC(followStakeRaw > 0n ? followStakeRaw : fadeStakeRaw)}
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                )}

              </div>

            </aside>

          </div>

        </div>
      </PageContainer>

      {/* Dedicated Market Detail Stake Modal */}
      {stakeModalSide !== null && !isV2 && (
        <MarketDetailStakeModal
          market={market}
          side={stakeModalSide}
          isOpen={true}
          onClose={() => setStakeModalSide(null)}
        />
      )}

      {/* V2 AMM Position Modal */}
      {isV2 && v2TradeSide !== null && ACCOUNTS_ENABLED && v2MarketAddress && (
        <AccountTradeModal
          marketAddress={v2MarketAddress}
          question={market.title}
          initialBuyYes={sideBuysYes(v2TradeSide, market.agentPick)}
          onClose={() => {
            setV2TradeSide(null);
            setQuickBetLimit(null);
            void Promise.all([refetchV2YesBalance(), refetchV2NoBalance(), refetchV2Reserves()]);
          }}
        />
      )}
      {isV2 && v2TradeSide !== null && !ACCOUNTS_ENABLED && (
        <ExternalV2PositionModal
          market={toLiveMarketFromV2(market, priceModel.kind === 'v2-price' ? priceModel.yesShare : null)}
          initialSide={v2TradeSide}
          aiPick={aiPick}
          quickBetLimit={quickBetLimit ?? undefined}
          onClose={() => {
            setV2TradeSide(null);
            setQuickBetLimit(null);
            void Promise.all([refetchV2YesBalance(), refetchV2NoBalance(), refetchV2Reserves()]);
          }}
        />
      )}

      {isV2 && sellOpen && v2MarketAddress && v2AmmAddress && ACCOUNTS_ENABLED && (
        <AccountSellModal
          marketAddress={v2MarketAddress}
          ammAddress={v2AmmAddress}
          question={market.title}
          onClose={() => {
            setSellOpen(false);
            void Promise.all([refetchV2YesBalance(), refetchV2NoBalance(), refetchV2Reserves()]);
          }}
        />
      )}
      {isV2 && sellOpen && v2MarketAddress && v2AmmAddress && !ACCOUNTS_ENABLED && (
        <SellPositionModal
          marketAddress={v2MarketAddress}
          ammAddress={v2AmmAddress}
          question={market.title}
          onClose={() => {
            setSellOpen(false);
            void Promise.all([refetchV2YesBalance(), refetchV2NoBalance(), refetchV2Reserves()]);
          }}
        />
      )}
    </div>
  );
}
