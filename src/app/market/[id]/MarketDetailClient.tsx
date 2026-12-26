'use client';

import { marketLiquidityUsdc, versionBadge } from '@/lib/market-honesty';
import React, { useState } from 'react';
import dynamic from 'next/dynamic';
import AgentForecasts from '@/components/signals/AgentForecasts';
import type { AISignal, SignalCoverageRecord } from '@/lib/signal-intelligence/types';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';
import Link from 'next/link';
import PageContainer from '@/components/layout/PageContainer';
import { StakeModal } from '@/components/markets/StakeModal';
import { formatDateTime, formatNumber } from '@/lib/format-time';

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
const MarketTradeSheet = dynamic(
  () => import('@/components/markets/MarketTradeSheet').then((mod) => mod.MarketTradeSheet),
  { ssr: false },
);
const PoolSeedSheet = dynamic(
  () => import('@/components/markets/PoolSeedSheet').then((mod) => mod.PoolSeedSheet),
  { ssr: false }
);
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { ARCSIGNAL_MARKET_V2_1_ABI } from '@/lib/contracts-v2_1';
import { v3MarketState } from '@/lib/market-trade-ui';
import { buildNetwork } from '@/lib/network-selection';
import { isSeedWallet } from '@/lib/pool-seed';
import { claimLabel, useMarketClaim } from '@/hooks/useMarketClaim';
import WalletShares from '@/components/markets/WalletShares';
import { useAfterTrade, usePortfolio } from '@/hooks/usePortfolio';
import { formatUsd } from '@/components/ui/format';
import { centsOf } from '@/lib/market-facts';
import { claimedRaw as claimedTotal, DUST } from '@/lib/trade-history';
import { claimFor } from '@/lib/v2_1-portfolio';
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
import TrendingBadge from '@/components/markets/TrendingBadge';
import SettlementStatus from '@/components/markets/SettlementStatus';
import ShareMenu from '@/components/markets/ShareMenu';
import { MarketTimeline } from '@/components/markets/MarketTimeline';
import { useGlobalTime } from '@/hooks/useGlobalTime';
import { Market, StakeSide } from '@/types';
import { useReadContract, useReadContracts, useAccount, usePublicClient, useWalletClient } from 'wagmi';
import { decodeEventLog } from 'viem';
import { ARCSIGNAL_ADDRESS, ARCSIGNAL_ABI, CANCELLATION_REFUNDS_ENABLED } from '@/lib/contracts';
import { ARCSIGNAL_MARKET_V2_ABI, OUTCOME_TOKEN_V2_ABI, PREDICTION_MARKET_AMM_V2_ABI } from '@/lib/contracts-v2';
import { calculateParimutuelPayoutRaw } from '@/lib/parimutuel-math';
import { aiPicksYes, sideBuysYes, questionOutcome, v2PoolUnfunded, v2YesProbability } from '@/lib/market-insight';
import { aiPickLabel, sideForToken, tradeButton, type Token, inlineHint } from '@/lib/market-display';
import { agreementLabel, familyLabel } from '@/lib/signal-intelligence/forecast-summary';
import { detailPriceModel, PayoutCards, PriceBar, TradingWindowNote } from '@/components/markets/DetailTradeSummary';
import { tradingStatus } from '@/lib/v2_1-trade';
import { OddsGapBadge } from '@/components/markets/OddsGapBadge';
import { QuickFollowAi } from '@/components/markets/QuickFollowAi';
import { XIntentOrigin, XIntentOtherSide } from '@/components/markets/XIntentPanel';
import { xIntentLabel, xIntentOwnSource, type XIntentDisplay } from '@/lib/x-intent-display';
import type { ResolutionEvidence } from '@/lib/oracle-evidence';
import {
  formatMarketDetailUSDC,
  toHumanUsdcNumber,
} from './marketDetailFormatters';
import toast from 'react-hot-toast';
import { showTxToast } from '@/components/ui/TxToast';
import MarketHeader from './sections/MarketHeader';
import { MarketResearch } from './sections/ResearchSection';
import DetailSection from './sections/DetailSection';
import GapCard from './sections/GapCard';
import SettlementSection from './sections/SettlementSection';
import InkLink from '@/components/ui/InkLink';
import CopyButton from '@/components/ui/CopyButton';
import { closesInLabel } from '@/lib/market-scale';
import TradePanel from '@/components/markets/TradePanel';
import MobileTradeBar from '@/components/markets/MobileTradeBar';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import Sheet from '@/components/ui/Sheet';
import Button from '@/components/ui/Button';
import { requestSignIn } from '@/lib/account/quote';
import {
  ChevronDown,
  ChevronRight,
  TrendingUp,
  TrendingDown,
  Gavel,
  CheckCircle2,
  XCircle,
  Clock,
  ShieldCheck,
  ExternalLink,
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
  /** Unix seconds when the server rendered the page; the countdown starts from it. */
  renderedAt: number;
}

function getTimeframe(marketId: string) {
  return marketId.match(/-PRICE-(5m|15m|1h|4h|24h)-/)?.[1] ?? null;
}

function safeAddress(value: string | undefined): `0x${string}` | undefined {
  return value && /^0x[a-fA-F0-9]{40}$/.test(value) ? value as `0x${string}` : undefined;
}

export default function MarketDetailClient({ market, resolutionEvidence, initialSignals, signalCoverage, oddsVenues = [], xIntent = null, archivedNote = null, renderedAt }: MarketDetailClientProps) {
  const trade = useTradeNetwork();
  const isV3 = trade.version === 'v3';
  const intentSource = xIntentOwnSource(xIntent);
  const [stakeModalSide, setStakeModalSide] = useState<StakeSide | null>(null);
  const [v2TradeSide, setV2TradeSide] = useState<PositionSide | null>(null);
  const [quickBetLimit, setQuickBetLimit] = useState<number | null>(null);
  const [sellOpen, setSellOpen] = useState(false);
  /** Selling what the visitor's own wallet holds, next to a Probex account (WalletShares). */
  const [walletSellOpen, setWalletSellOpen] = useState(false);
  const afterTrade = useAfterTrade();
  const marketClaim = useMarketClaim();
  const [v3Trade, setV3Trade] = useState<{ mode: 'buy' | 'sell'; token: Token } | null>(null);
  const [seedOpen, setSeedOpen] = useState(false);
  const [isClaiming, setIsClaiming] = useState(false);
  const [tradeSheetOpen, setTradeSheetOpen] = useState(false);
  const isV2 = market.protocolVersion === 2;
  // V2.1 and V3 markets have a trading cutoff; old V2 ones do not.
  const isCurrent = isV2 && Boolean(market.proof?.tradingCutoff);

  const { address: walletAddress } = useAccount();
  // With Probex accounts on, balances and positions belong to the signed-in account.
  const probexAccount = useProbexAccount();
  const usingAccount = trade.accounts && probexAccount.address !== null;
  const address = usingAccount ? probexAccount.address ?? undefined : walletAddress;
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: trade.chain.id });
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
    chainId: trade.chain.id,
    query: { enabled: !isV2, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: followRaw, refetch: refetchFollow } = useReadContract({
    address: ARCSIGNAL_ADDRESS,
    abi: ARCSIGNAL_ABI,
    functionName: 'followStakes',
    args: address ? [market.marketId, address] : undefined,
    chainId: trade.chain.id,
    query: { enabled: !!address && !isV2, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: fadeRaw, refetch: refetchFade } = useReadContract({
    address: ARCSIGNAL_ADDRESS,
    abi: ARCSIGNAL_ABI,
    functionName: 'fadeStakes',
    args: address ? [market.marketId, address] : undefined,
    chainId: trade.chain.id,
    query: { enabled: !!address && !isV2, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: claimedRaw, refetch: refetchClaimed } = useReadContract({
    address: ARCSIGNAL_ADDRESS,
    abi: ARCSIGNAL_ABI,
    functionName: 'claimed',
    args: address ? [market.marketId, address] : undefined,
    chainId: trade.chain.id,
    query: { enabled: !!address && !isV2, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: v2ReservesRaw } = useReadContract({
    address: v2AmmAddress,
    abi: PREDICTION_MARKET_AMM_V2_ABI,
    functionName: 'reserves',
    chainId: trade.chain.id,
    query: { enabled: isV2 && !!v2AmmAddress, staleTime: 10_000, refetchInterval: 12_000 },
  });

  // The wallet's share of the pool (V2.1): whoever put seed in can always take it back out.
  const { data: poolSharesRaw } = useReadContract({
    address: v2AmmAddress,
    abi: OUTCOME_TOKEN_V2_ABI, // the pool share is an ERC-20 too
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: trade.chain.id,
    query: { enabled: Boolean(market.proof?.tradingCutoff && address && v2AmmAddress), staleTime: 10_000 },
  });

  const { data: v2ProtocolFeeBpsRaw } = useReadContract({
    address: v2AmmAddress,
    abi: PREDICTION_MARKET_AMM_V2_ABI,
    functionName: 'protocolFeeBps',
    chainId: trade.chain.id,
    query: { enabled: isV2 && !!v2AmmAddress, staleTime: 60_000 },
  });

  const { data: v2LpFeeBpsRaw } = useReadContract({
    address: v2AmmAddress,
    abi: PREDICTION_MARKET_AMM_V2_ABI,
    functionName: 'lpFeeBps',
    chainId: trade.chain.id,
    query: { enabled: isV2 && !!v2AmmAddress, staleTime: 60_000 },
  });

  const { data: v2YesBalanceRaw } = useReadContract({
    address: v2YesTokenAddress,
    abi: OUTCOME_TOKEN_V2_ABI,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: trade.chain.id,
    query: { enabled: isV2 && !!address && !!v2YesTokenAddress, staleTime: 10_000, refetchInterval: 12_000 },
  });

  const { data: v2NoBalanceRaw } = useReadContract({
    address: v2NoTokenAddress,
    abi: OUTCOME_TOKEN_V2_ABI,
    functionName: 'balanceOf',
    args: address ? [address] : undefined,
    chainId: trade.chain.id,
    query: { enabled: isV2 && !!address && !!v2NoTokenAddress, staleTime: 10_000, refetchInterval: 12_000 },
  });

  // The market's state comes from the chain: the index can be days behind, and a claim must not wait for it.
  const { data: chainStateRaw } = useReadContracts({
    contracts: v2MarketAddress ? (['marketState', 'outcome', 'tradingOpen'] as const).map((functionName) => ({
      address: v2MarketAddress, abi: ARCSIGNAL_MARKET_V2_1_ABI, functionName, chainId: trade.chain.id,
    })) : [],
    query: { enabled: isCurrent && !!v2MarketAddress, staleTime: 10_000, refetchInterval: 12_000 },
  });
  const chainState = isCurrent ? v3MarketState(chainStateRaw?.map((r) => r.result)) : null;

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

  // V2 AMM: the scarcer token is the pricier one, so P(YES) = noReserve / total. Only from live reserves: the indexed
  // fallback holds liabilities, not prices, so before the reserves load the page shows a loading state.
  const v2Unfunded = isV2 && v2Reserves !== undefined && v2PoolUnfunded(v2Reserves[0], v2Reserves[1]);
  const v2YesProb = isV2 && v2Reserves && !v2Unfunded ? v2YesProbability(v2Reserves[0], v2Reserves[1]) : null;
  const priceModel = detailPriceModel({
    isV2,
    prediction: market.agentPick,
    followPoolRaw,
    fadePoolRaw,
    v2YesProbability: v2YesProb,
    v2Unfunded,
  });
  const { followToken } = priceModel;
  const buyYes = tradeButton({ token: 'YES', aiPick });
  const buyNo = tradeButton({ token: 'NO', aiPick });
  const yesPoolHuman = followToken === 'YES' ? followPool : fadePool;
  const noPoolHuman = followToken === 'YES' ? fadePool : followPool;
  // V1 trades on chain as Follow (0) / Fade (1); V2 as FOLLOW / FADE. Map each token to the side that buys it.
  const v1SideFor = (token: Token): StakeSide => sideForToken(token, market.agentPick) as StakeSide;
  const v2SideFor = (token: Token): PositionSide => (sideForToken(token, market.agentPick) === 0 ? 'FOLLOW' : 'FADE');

  const followStakeRaw = (followRaw as bigint) || 0n;
  const fadeStakeRaw = (fadeRaw as bigint) || 0n;
  const v2YesBalance = (v2YesBalanceRaw as bigint) || 0n;
  const v2NoBalance = (v2NoBalanceRaw as bigint) || 0n;
  const v2ProtocolFeeBps = typeof v2ProtocolFeeBpsRaw === 'number' ? v2ProtocolFeeBpsRaw : Number(v2ProtocolFeeBpsRaw ?? 0);
  const v2LpFeeBps = typeof v2LpFeeBpsRaw === 'number' ? v2LpFeeBpsRaw : Number(v2LpFeeBpsRaw ?? 0);
  const holdsPosition = isV2 ? v2YesBalance + v2NoBalance > 0n : followStakeRaw + fadeStakeRaw > 0n;
  const isClaimed = (claimedRaw as boolean) || false;
  const resolved = chainState?.settled ?? liveMarket?.resolved ?? market.resolved;
  // market.outcome is the product label (FOLLOW = AI's pick won). V2 claims need the
  // real question result (1 = YES, 2 = NO), so convert back using the AI's pick.
  const productOutcome = market.outcome === 'FOLLOW' ? 1 : market.outcome === 'FADE' ? 2 : 0;
  const v2QuestionOutcome = questionOutcome(productOutcome, isFollowAi);
  const outcome = chainState?.outcome ?? liveMarket?.outcome ?? (isV2 ? v2QuestionOutcome : productOutcome);
  // V2 outcome is the question result (1 = YES). V1 outcome 1 means the follow side (the AI's pick) won.
  const yesWon = isV2 ? outcome === 1 : (outcome === 1) === isFollowAi;
  const winningLabel = `${yesWon ? 'YES' : 'NO'} WON`;

  const now = useGlobalTime(renderedAt);
  const isPending = !resolved && (market.status === 'PENDING_RESOLUTION' || market.resolutionTime <= now);
  const isClosed = !resolved && !isPending && (chainState ? chainState.closed : market.status === 'CLOSED');
  const isOpen = !resolved && !isPending && !isClosed;
  const timeframe = getTimeframe(market.marketId);
  // V2.1 markets stop trading at their cutoff (or when closed early); V2 markets have no cutoff.
  const v21Status = market.proof?.tradingCutoff
    ? tradingStatus({
      closeTime: market.resolutionTime, tradingCutoff: market.proof.tradingCutoff,
      closedEarlyAt: market.proof.closedEarlyAt ?? null, nowSec: now,
    })
    : null;

  const isPaused = isCurrent && isOpen && v21Status?.open !== false && chainState?.trading === false;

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

  // V2.1 and V3: what this wallet can claim, from the result and the tokens on chain, and what it did here before.
  const currentClaim = isCurrent && chainState?.settled
    ? claimFor(outcome === 0 ? { stage: 'voided' } : { stage: 'resolved', outcome: outcome === 1 ? 'YES' : 'NO' }, v2YesBalance, v2NoBalance) : null;
  const claimItem = currentClaim && currentClaim.payout >= DUST && v2MarketAddress ? {
    marketId: market.marketId, marketAddress: v2MarketAddress, claim: currentClaim.kind === 'winning'
      ? { kind: 'winning' as const, payoutRaw: String(currentClaim.payout), amountRaw: String(currentClaim.amount), yesRaw: '0', noRaw: '0' }
      : { kind: 'voided' as const, payoutRaw: String(currentClaim.payout), amountRaw: '0', yesRaw: String(currentClaim.yes), noRaw: String(currentClaim.no) },
  } : null;
  const portfolio = usePortfolio(address, { enabled: isCurrent && !isV3 });
  const mine = portfolio.data?.history?.find((entry) => entry.marketId === market.marketId) ?? null;
  const lastClaim = mine?.trades.findLast((t) => t.kind === 'claim' || t.kind === 'refund') ?? null;

  const handleClaim = async () => {
    if (claimItem) {
      if (marketClaim.wrongNetwork) { marketClaim.switchNetwork(); return; }
      setIsClaiming(true);
      await marketClaim.claim(claimItem);
      setIsClaiming(false);
      return;
    }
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
        toast.dismiss(toastId);
        showTxToast({ title: refundable ? 'Refund claimed' : 'Winnings claimed', hash });
        void afterTrade.confirmed(null);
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
      toast.dismiss(toastId);
      showTxToast({ title: refundable ? 'Stake refunded' : 'Winnings claimed', hash });
      await Promise.all([refetchMarket(), refetchFollow(), refetchFade(), refetchClaimed()]);
    } catch (err: unknown) {
      console.error('Claim failed:', err);
      const errMsg = 'Claim failed: ' + (err instanceof Error ? err.message : 'Unknown error');
      toast.error(errMsg, { id: toastId });
    } finally {
      setIsClaiming(false);
    }
  };

  // Status mapping
  let statusLabel = 'Open';
  let statusTone: ChipTone = 'success';
  let statusAlertMessage = '';

  if (resolved) {
    if (outcome === 0) {
      statusLabel = 'Cancelled';
      statusTone = 'neutral';
      statusAlertMessage = isV2
        ? 'This market was cancelled. Every YES or NO token you hold pays 0.50 USDC. Claim it on this page.'
        : CANCELLATION_REFUNDS_ENABLED
        ? 'This market was cancelled. Participants can claim their original stakes as refunds.'
        : 'This legacy market was cancelled. This deployed contract has no participant refund method.';
    } else {
      statusLabel = 'Resolved';
      statusTone = 'info';
      statusAlertMessage = `Market settlement verified on-chain. Outcome: ${winningLabel}.`;
    }
  } else if (isPending) {
    statusLabel = 'Pending resolution';
    statusTone = 'warning';
    statusAlertMessage = 'Countdown expired — awaiting oracle resolution. Trading is disabled until settlement is recorded.';
  } else if (isClosed) {
    statusLabel = 'Closed';
    statusTone = 'warning';
    statusAlertMessage = 'Market closed for trading — awaiting resolution.';
  }

  const needsSignIn = trade.accounts && isOpen && probexAccount.status === 'signed-out';
  const panelTitle = resolved ? 'Settlement' : isOpen ? 'Trade' : 'Trading closed';
  const panelSubtitle = resolved ? 'The recorded outcome and your claim.' : isOpen ? 'Take a position on this question.' : 'Waiting for the result to be recorded.';
  const agreementText = aiPick && market.agreement
    ? `${agreementLabel(market.agreement)}${familyLabel(market.agreement) ? ` · ${familyLabel(market.agreement)}` : ''}`
    : null;
  const canAddSeed = isOpen && Boolean(v21Status?.open) && isSeedWallet(address);
  const seedAddresses = v21Status && address && v2MarketAddress && v2AmmAddress && (canAddSeed || (poolSharesRaw ?? 0n) > 0n)
    ? { market: v2MarketAddress, amm: v2AmmAddress } : null;
  const tradeOverlayOpen = stakeModalSide !== null || v2TradeSide !== null || v3Trade !== null || sellOpen || walletSellOpen || seedOpen;
  const openBuy = (token: Token) => {
    if (isV3) { setV3Trade({ mode: 'buy', token }); return; }
    setQuickBetLimit(null);
    setV2TradeSide(v2SideFor(token));
  };
  const openSell = () => {
    if (isV3) setV3Trade({ mode: 'sell', token: v2YesBalance >= v2NoBalance ? 'YES' : 'NO' });
    else setSellOpen(true);
  };

  const tradeControls = (
    <div className="space-y-5">
                {/* A settled market has no price to act on: its panel starts with the result and the claim. */}
                {!(isV2 && resolved) && (
                  <>
                    {/* Protocol Trading Fee Visible */}
                    <div className="flex items-center justify-between border-b border-rule pb-3.5 text-[13px]">
                      <span className="font-medium text-ink-2">Trading fee</span>
                      <span className="font-mono text-ink num">{isV2 ? `${v2ProtocolFeeBps + v2LpFeeBps} bps` : '0% (No Fee)'}</span>
                    </div>

                    {/* Market price (V2) or pool share (V1), labeled by kind */}
                    <PriceBar model={priceModel} />
                    {!isV2 && totalPool > 0 && (
                      <div className="flex items-center justify-between font-mono text-xs text-ink-2 tabular-nums">
                        <span>YES side {formatMarketDetailUSDC(yesPoolHuman)}</span>
                        <span>NO side {formatMarketDetailUSDC(noPoolHuman)}</span>
                      </div>
                    )}

                    {/* Payout per winning token: V1 pool estimate, V2 1 USDC per share */}
                    <PayoutCards model={priceModel} />
                    <TradingWindowNote status={v21Status} />
                  </>
                )}

                {/* Active Trading Controls or Claim Section */}
                {isOpen && !isV2 ? (
                  <div className="space-y-4 pt-1">
                    <div className="space-y-2.5">
                      <button
                        type="button"
                        onClick={() => setStakeModalSide(v1SideFor('YES'))}
                        className="w-full min-h-[50px] flex items-center justify-between py-3 px-5 rounded-full border border-yes/40 bg-yes-subtle hover:bg-yes text-yes hover:text-on-yes hover:shadow-press font-sans font-semibold text-[14px] tracking-[-0.01em] transition-[background-color,color,border-color,box-shadow,transform] duration-200 ease-in-std hover:scale-[1.01] active:scale-[0.98] motion-reduce:transform-none group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-yes focus-visible:ring-offset-2 focus-visible:ring-offset-panel"
                      >
                        <div className="flex items-center gap-2">
                          <CheckCircle2 size={18} />
                          <span>{buyYes.label}</span>
                          {buyYes.hint && <span className="font-normal opacity-80">({inlineHint(buyYes.hint)})</span>}
                        </div>
                        
                      </button>
                      <button
                        type="button"
                        onClick={() => setStakeModalSide(v1SideFor('NO'))}
                        className="w-full min-h-[50px] flex items-center justify-between py-3 px-5 rounded-full border border-no/40 bg-no-subtle hover:bg-no text-no hover:text-on-no hover:shadow-press font-sans font-semibold text-[14px] tracking-[-0.01em] transition-[background-color,color,border-color,box-shadow,transform] duration-200 ease-in-std hover:scale-[1.01] active:scale-[0.98] motion-reduce:transform-none group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-no focus-visible:ring-offset-2 focus-visible:ring-offset-panel"
                      >
                        <div className="flex items-center gap-2">
                          <XCircle size={18} />
                          <span>{buyNo.label}</span>
                          {buyNo.hint && <span className="font-normal opacity-80">({inlineHint(buyNo.hint)})</span>}
                        </div>
                        
                      </button>
                    </div>

                    <div className="p-4 rounded-2xl bg-sunken/60 border border-rule text-[12.5px] text-ink-2 leading-relaxed space-y-1">
                      <p>Buy YES if you think the answer is yes, Buy NO if not.{aiPick ? ` The AI picked ${aiPick}.` : ''}</p>
                      <p>Winners split the pool, so the payout is an estimate until the market closes.</p>
                    </div>
                  </div>
                ) : isOpen && isV2 && (!v21Status || v21Status.open) && chainState?.trading !== false ? (
                  <div className="space-y-4 pt-1">
                    {aiPick && !v2Unfunded && !isV3 && (
                      <QuickFollowAi
                        aiSideLabel={aiPick}
                        onQuickBet={(limit) => {
                          setQuickBetLimit(limit);
                          setV2TradeSide(v2SideFor(aiPick));
                        }}
                      />
                    )}
                    {v2Unfunded && (
                      <div className="rounded-2xl border border-rule bg-sunken/60 p-4 text-[12.5px] leading-relaxed text-ink-2">
                        <strong className="block text-[13.5px] text-ink">Not open for trading yet</strong>
                        This market&apos;s pool has no USDC in it, so nobody can buy or sell. Trading starts as soon as seed is added.
                      </div>
                    )}
                    <div className={v2Unfunded ? 'hidden' : 'space-y-2.5'}>
                      <button
                        type="button"
                        onClick={() => openBuy('YES')}
                        className="w-full min-h-[50px] flex items-center justify-between py-3 px-5 rounded-full border border-yes/40 bg-yes-subtle hover:bg-yes text-yes hover:text-on-yes hover:shadow-press font-sans font-semibold text-[14px] tracking-[-0.01em] transition-[background-color,color,border-color,box-shadow,transform] duration-200 ease-in-std hover:scale-[1.01] active:scale-[0.98] motion-reduce:transform-none group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-yes focus-visible:ring-offset-2 focus-visible:ring-offset-panel"
                      >
                        <div className="flex items-center gap-2">
                          <CheckCircle2 size={18} />
                          <span>{buyYes.label}</span>
                          {buyYes.hint && <span className="font-normal opacity-80">({inlineHint(buyYes.hint)})</span>}
                        </div>
                        <span className="font-mono text-xs tabular-nums font-bold">{priceModel.tokenPrice('YES') ?? '…'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => openBuy('NO')}
                        className="w-full min-h-[50px] flex items-center justify-between py-3 px-5 rounded-full border border-no/40 bg-no-subtle hover:bg-no text-no hover:text-on-no hover:shadow-press font-sans font-semibold text-[14px] tracking-[-0.01em] transition-[background-color,color,border-color,box-shadow,transform] duration-200 ease-in-std hover:scale-[1.01] active:scale-[0.98] motion-reduce:transform-none group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-no focus-visible:ring-offset-2 focus-visible:ring-offset-panel"
                      >
                        <div className="flex items-center gap-2">
                          <XCircle size={18} />
                          <span>{buyNo.label}</span>
                          {buyNo.hint && <span className="font-normal opacity-80">({inlineHint(buyNo.hint)})</span>}
                        </div>
                        <span className="font-mono text-xs tabular-nums font-bold">{priceModel.tokenPrice('NO') ?? '…'}</span>
                      </button>
                      {address && v2YesBalance + v2NoBalance > 0n && v2MarketAddress && v2AmmAddress ? (
                        <button
                          type="button"
                          onClick={openSell}
                          className="w-full min-h-[44px] rounded-full border border-rule bg-panel text-ink hover:border-rule-strong hover:bg-sunken font-sans font-semibold text-[13.5px] transition-[background-color,color,border-color,box-shadow,transform] duration-200 ease-in-std hover:scale-[1.01] active:scale-[0.98] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
                        >
                          Sell your position for USDC
                        </button>
                      ) : null}
                    </div>

                    <div className="p-4 rounded-2xl bg-sunken/60 border border-rule text-[12.5px] text-ink-2 leading-relaxed space-y-1">
                      <p>
                        <strong className="text-ink">AMM Liquidity:</strong> Instant swaps with continuous AMM pricing and early exit support.
                      </p>
                      <dl className="grid grid-cols-2 gap-2 text-xs font-mono mt-2">
                        <div className="rounded-xl border border-rule bg-panel p-2.5">
                          <dt className="text-ink-2 font-sans">YES reserve</dt>
                          <dd className="mt-1 text-yes">{formatMarketDetailUSDC(toHumanUsdcNumber(v2Reserves?.[0] ?? 0n))}</dd>
                        </div>
                        <div className="rounded-xl border border-rule bg-panel p-2.5">
                          <dt className="text-ink-2 font-sans">NO reserve</dt>
                          <dd className="mt-1 text-no">{formatMarketDetailUSDC(toHumanUsdcNumber(v2Reserves?.[1] ?? 0n))}</dd>
                        </div>
                      </dl>
                    </div>
                  </div>
                ) : !resolved ? (
                  <div className="p-5 rounded-2xl bg-sunken/60 border border-rule space-y-2 text-center">
                    <Clock size={24} className="mx-auto text-warning" />
                    <h4 className="font-mono text-xs font-bold text-ink">
                      {isPaused ? 'Trading is paused' : 'Trading closed'}
                    </h4>
                    <p className="text-xs text-ink-2 leading-relaxed">
                      {isPaused
                        ? 'Nobody can buy or sell for now. You keep the tokens you hold, and this page shows when trading is open again.'
                        : 'The result has not been recorded yet. If you hold a position, you can claim here once the market settles.'}
                    </p>
                    {isV2 && address && v2YesBalance > 0n && v2NoBalance > 0n && v2MarketAddress && v2AmmAddress ? (
                      <button
                        type="button"
                        onClick={openSell}
                        className="w-full min-h-[44px] rounded-full border border-rule bg-panel text-ink hover:border-rule-strong hover:bg-sunken font-sans font-semibold text-[13.5px] transition-[background-color,color,border-color,box-shadow,transform] duration-200 ease-in-std hover:scale-[1.01] active:scale-[0.98] motion-reduce:transform-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
                      >
                        Merge YES + NO back into USDC
                      </button>
                    ) : null}
                  </div>
                ) : (
                  /* Resolved / Claim Section */
                  <div className="space-y-4 pt-1">
                    <div className="p-5 rounded-2xl bg-sunken/60 border border-rule space-y-2 text-center">
                      <Gavel size={24} className="mx-auto text-ink" />
                      <h4 className="font-mono text-xs font-bold text-ink">
                        Official Outcome Recorded
                      </h4>
                      <p className={`font-mono text-lg font-bold tracking-tight ${
                        outcome === 0 ? 'text-ink' : yesWon ? 'text-yes' : 'text-no'
                      }`}>
                        {outcome === 0 ? 'CANCELLED / REFUND' : winningLabel}
                      </p>
                    </div>

                    {(isCurrent ? claimItem !== null : (userWon || refundable) && !isClaimed) && (
                      <Button size="lg" className="w-full" onClick={() => void handleClaim()} disabled={isClaiming || !address} loading={isClaiming}>
                        {isClaiming ? 'Claiming…'
                          : claimItem ? (marketClaim.wrongNetwork ? `Switch to ${marketClaim.networkName} to claim` : claimLabel(claimItem.claim))
                          : `${refundable ? 'Claim refund' : 'Claim'} ${formatUsd(payout)}`}
                      </Button>
                    )}

                    {!claimItem && (lastClaim && mine ? (
                      <div className="rounded-2xl border border-success/40 bg-success/10 px-4 py-3 text-center text-sm text-ink">
                        <p className="font-medium">{lastClaim.kind === 'refund' ? 'Refund claimed' : 'You won'}: {formatUsd(Number(claimedTotal(mine)) / 1e6)} is in your USDC balance.</p>
                        <InkLink href={`${trade.explorer}/tx/${lastClaim.hash}`} external className="mt-1 text-xs">View the claim</InkLink>
                      </div>
                    ) : (userWon || refundable) && isClaimed ? (
                      <div className="rounded-2xl border border-success/40 bg-success/10 px-4 py-3 text-center text-sm font-medium text-ink">
                        {refundable ? 'Refund' : 'Winnings'} claimed
                      </div>
                    ) : !userWon && !refundable && holdsPosition ? (
                      <p className="rounded-2xl border border-rule bg-sunken px-4 py-3 text-center text-sm text-ink-2">
                        You lost this one. The result is {yesWon ? 'YES' : 'NO'}, so your {yesWon ? 'NO' : 'YES'} shares pay nothing.
                      </p>
                    ) : !holdsPosition ? (
                      <p className="rounded-2xl border border-rule bg-sunken px-4 py-3 text-center text-sm text-ink-2">
                        {!address ? 'Connect your wallet to see whether you can claim.' : mine?.status === 'sold' ? 'You sold your shares before the result.' : portfolio.isFetching ? 'Updating…' : 'You have no position in this market.'}
                      </p>
                    ) : null)}
                  </div>
                )}

                {isCurrent && v2MarketAddress && (
                  <WalletShares marketId={market.marketId} marketAddress={v2MarketAddress} onSell={() => setWalletSellOpen(true)} />
                )}

                {seedAddresses && (
                  <Button variant="secondary" size="lg" className="w-full" onClick={() => setSeedOpen(true)}>
                    {canAddSeed ? 'Add or take back seed' : 'Take back your seed'}
                  </Button>
                )}

                {/* User's Current Position */}
                {address && (isV2 ? (v2YesBalance > 0n || v2NoBalance > 0n) : (followStakeRaw > 0n || fadeStakeRaw > 0n)) && (
                  <div className="p-4 rounded-2xl bg-sunken/60 border border-rule space-y-2 font-sans">
                    <span className="font-mono text-xs font-bold text-ink block">
                      Your Position
                    </span>
                    {isV2 ? (
                      <dl className="space-y-1.5 text-xs">
                        {([['YES', v2YesBalance], ['NO', v2NoBalance]] as const).flatMap(([token, held]) => {
                          if (held < DUST) return [];
                          const price = v2YesProb === null ? null : token === 'YES' ? v2YesProb : 1 - v2YesProb;
                          const worth = resolved ? (outcome === 0 ? 0.5 : (outcome === 1) === (token === 'YES') ? 1 : 0) : price;
                          const side = mine?.sides.find((entry) => entry.token === token);
                          return [
                            <div key={token} className="flex justify-between gap-3">
                              <dt className="text-ink-2">{formatNumber(toHumanUsdcNumber(held), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {token} shares{side?.avgPriceMicro ? `, bought at ${centsOf(Number(side.avgPriceMicro) / 1e6, 'YES')}` : ''}</dt>
                              <dd className={`font-mono font-bold num ${token === 'YES' ? 'text-yes' : 'text-no'}`}>{worth === null ? 'No price' : formatUsd(toHumanUsdcNumber(held) * worth)}</dd>
                            </div>,
                          ];
                        })}
                        {mine?.pnlRaw && (
                          <div className="flex justify-between gap-3 border-t border-rule pt-1.5">
                            <dt className="text-ink-2">{mine.final ? 'Profit or loss' : 'Profit or loss so far'}</dt>
                            <dd className="font-mono text-ink num">{Number(mine.pnlRaw) > 0 ? '+' : Number(mine.pnlRaw) < 0 ? '−' : ''}{formatUsd(Math.abs(Number(mine.pnlRaw)) / 1e6)}</dd>
                          </div>
                        )}
                      </dl>
                    ) : (
                      <>
                        <div className="flex justify-between text-xs">
                          <span className="text-ink-2">Staked Side:</span>
                          <strong className={`font-mono font-bold ${followStakeRaw > 0n ? 'text-yes' : 'text-no'}`}>
                            {followStakeRaw > 0n ? followToken : followToken === 'YES' ? 'NO' : 'YES'} side
                          </strong>
                        </div>
                        <div className="flex justify-between text-xs">
                          <span className="text-ink-2">Amount:</span>
                          <span className="font-mono text-ink font-bold tabular-nums">
                            {formatMarketDetailUSDC(followStakeRaw > 0n ? followStakeRaw : fadeStakeRaw)}
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                )}
    </div>
  );

  return (
    <>
      <PageContainer className="pt-6 pb-28 lg:pb-16">
        <div className="space-y-6">
          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm text-ink-3">
            <Link href="/markets" className="hover:text-ink">Markets</Link>
            <ChevronRight aria-hidden size={14} />
            <span className="capitalize text-ink-2">{market.category}</span>
            {timeframe && (
              <>
                <ChevronRight aria-hidden size={14} />
                <span className="text-ink-2">{timeframe}</span>
              </>
            )}
          </nav>

          {archivedNote ? (
            <div role="note" className="rounded-lg border border-rule bg-sunken px-4 py-3 text-sm text-ink-2">{archivedNote}</div>
          ) : null}

          {statusAlertMessage && (
            <div
              role="status"
              className={`flex items-start gap-3 rounded-lg border px-4 py-3 text-sm ${
                resolved && outcome === 0 ? 'border-rule bg-sunken' : isPending || isClosed ? 'border-warning/40 bg-warning/10' : 'border-info/40 bg-info/10'
              }`}
            >
              {resolved && outcome === 0 ? (
                <AlertTriangle aria-hidden size={18} className="mt-0.5 shrink-0 text-ink-2" />
              ) : (
                <ShieldCheck aria-hidden size={18} className={`mt-0.5 shrink-0 ${isPending || isClosed ? 'text-warning' : 'text-info'}`} />
              )}
              <div>
                <p className="font-medium text-ink">Market status: {statusLabel}</p>
                <p className="mt-0.5 text-ink-2">{statusAlertMessage}</p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,1fr)_360px]">
            <div className="min-w-0 space-y-10">
              <div className="space-y-5">
                <MarketHeader
                  title={market.title}
                  category={market.category}
                  status={{ label: statusLabel, tone: statusTone }}
                  chips={
                    <>
                      {xIntent && <Chip tone="ai">{xIntentLabel(xIntent)}</Chip>}
                      {timeframe && <Chip>{timeframe}</Chip>}
                    </>
                  }
                  closes={
                    <span className="inline-flex items-center gap-1.5">
                      <Clock aria-hidden size={15} className="text-ink-3" />
                      {resolved ? 'Settled' : isPending ? 'Awaiting the recorded result' : closesInLabel(market.resolutionTime - now)}
                      <span aria-hidden className="text-ink-3">·</span>
                      <span className="text-ink-3">{formatDateTime(market.resolutionTime * 1000)}</span>
                    </span>
                  }
                  actions={
                    <ShareMenu
                      marketId={market.marketId}
                      question={market.title}
                      aiPick={aiPick}
                      aiConfidence={aiPick && typeof market.confidence === 'number' ? market.confidence : null}
                      marketYes={v2YesProb}
                    />
                  }
                  origin={
                    xIntent || oddsVenues.length > 1 || market.trend ? (
                      <>
                        {xIntent ? <XIntentOrigin marketId={market.marketId} intent={xIntent} /> : null}
                        <TrendingBadge trend={market.trend} />
                        {oddsVenues.length > 1 ? <OddsGapBadge venues={oddsVenues} /> : null}
                      </>
                    ) : null
                  }
                />
                <GapCard
                  price={isV2 ? v2YesProb : priceModel.kind === 'v1-pool' ? priceModel.yesShare : null}
                  priceKind={isV2 ? 'price' : 'pool'}
                  ai={forecastYes}
                  xLean={xIntent?.xLean ?? null}
                  showX={xIntent !== null}
                />
                <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                  <div className="rounded-2xl border border-rule/80 bg-panel px-4 py-3 shadow-card dark:shadow-none">
                    <dt className="text-xs text-ink-3">AI pick</dt>
                    <dd className="mt-0.5 font-medium text-ai">{aiPick ?? '—'}</dd>
                  </div>
                  <div className="rounded-2xl border border-rule/80 bg-panel px-4 py-3 shadow-card dark:shadow-none">
                    <dt className="text-xs text-ink-3">Agents</dt>
                    <dd className="mt-0.5 truncate text-ink" title={agreementText ?? undefined}>{agreementText ?? '—'}</dd>
                  </div>
                  <div className="rounded-2xl border border-rule/80 bg-panel px-4 py-3 shadow-card dark:shadow-none">
                    <dt className="text-xs text-ink-3">{isV2 ? 'Price' : 'Pool share'}</dt>
                    <dd className="mt-0.5 font-mono text-ink num">{priceModel.display ? priceModel.display.text : priceModel.status === 'loading' ? 'Loading…' : 'No stakes yet'}</dd>
                  </div>
                  <div className="rounded-2xl border border-rule/80 bg-panel px-4 py-3 shadow-card dark:shadow-none">
                    <dt className="text-xs text-ink-3">Liquidity</dt>
                    <dd className="mt-0.5 font-mono text-ink num">{formatMarketDetailUSDC(liquidityUsdc)}</dd>
                  </div>
                </dl>
              </div>

              <DetailSection id="history" title="How the price moved" description="The market price over time, with the AI forecast for reference.">
                {isV2 ? <PriceMoveNote marketId={market.marketId} /> : null}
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
              </DetailSection>

              <DetailSection id="forecast" title="Why the AI thinks so" description="Each agent's chance of YES and its reasons. Forecasts can be wrong.">
                {market.summary && (
                  <p className="max-w-reading text-[15px] leading-relaxed text-ink">{market.summary}</p>
                )}
                {(market.bull_case || market.bear_case) && (
                  <div className="grid gap-3 md:grid-cols-2">
                    {market.bull_case && (
                      <div className="rounded-2xl border border-rule/80 bg-panel p-5 shadow-card dark:shadow-none">
                        <p className="flex items-center gap-1.5 text-xs font-medium text-ink-2"><TrendingUp aria-hidden size={14} /> Case for YES</p>
                        <p className="mt-1.5 text-sm leading-relaxed text-ink">{market.bull_case}</p>
                      </div>
                    )}
                    {market.bear_case && (
                      <div className="rounded-2xl border border-rule/80 bg-panel p-5 shadow-card dark:shadow-none">
                        <p className="flex items-center gap-1.5 text-xs font-medium text-ink-2"><TrendingDown aria-hidden size={14} /> Case for NO</p>
                        <p className="mt-1.5 text-sm leading-relaxed text-ink">{market.bear_case}</p>
                      </div>
                    )}
                  </div>
                )}
                {market.keyFactors && market.keyFactors.length > 0 && (
                  <ul className="space-y-1.5 text-sm text-ink" aria-label="Key factors">
                    {market.keyFactors.map((factor, i) => (
                      <li key={i} className="flex gap-2"><span aria-hidden className="mt-2 h-1 w-1 shrink-0 rounded-full bg-ai" />{factor}</li>
                    ))}
                  </ul>
                )}
                <AgentForecasts
                  marketId={market.marketId}
                  initialSignals={initialSignals}
                  initialCoverage={signalCoverage}
                  marketYesProbability={v2YesProb}
                />
                <p className="flex flex-wrap items-center gap-1.5 text-xs text-ink-3">
                  <span>Data sources:</span>
                  {(market.data_sources && market.data_sources.length > 0
                    ? market.data_sources
                    : [intentSource ? intentSource.name : market.category === 'football' ? 'API-Football' : 'CoinGecko price feed']
                  ).map((src, i) => (
                    <span key={i} className="rounded-full border border-rule px-2 py-0.5 text-ink-2">{src}</span>
                  ))}
                </p>
              </DetailSection>

              {xIntent?.counterCase ? (
                <DetailSection id="other-side" title="The other side" description="The strongest case against how this market is framed.">
                  <XIntentOtherSide intent={xIntent} />
                </DetailSection>
              ) : null}

              <SettlementSection
                xIntent={xIntent}
                question={market.title}
                resolution={{
                  isV2,
                  settlementLive: isV2 ? trade.settlement.live : undefined,
                  singleOperator: trade.settlement.singleOperator,
                  arbiterMultisig: trade.settlement.arbiterMultisig,
                  checksChainlink: isV3 && market.category === 'crypto' && !intentSource,
                  category: market.category,
                  resolutionSource: market.resolution_source,
                  livenessSeconds: market.proof?.liveness,
                  voidAfterSeconds: market.proof?.voidAfter ? market.proof.voidAfter - market.resolutionTime : null,
                  externalSource: market.proof?.externalSettlement?.source,
                  intentSource: intentSource?.name,
                  intentSourceUrl: intentSource?.url,
                }}
              >
                <MarketTimeline
                  now={now}
                  resolutionTime={market.resolutionTime}
                  resolved={resolved}
                  outcome={market.outcome}
                  status={market.status}
                  openedAt={market.resolution_timestamp ? market.resolution_timestamp - 86400 : undefined}
                  tradingCutoff={market.proof?.tradingCutoff ?? undefined}
                  livenessSeconds={market.proof?.liveness}
                />
                {isV2 && !isOpen && v2MarketAddress && trade.settlement.live ? (
                  <SettlementStatus
                    marketAddress={v2MarketAddress}
                    onChange={() => void afterTrade.confirmed(null)}
                  />
                ) : null}
              </SettlementSection>

              <MarketResearch askGrok={process.env.NEXT_PUBLIC_ENABLE_ASK_GROK === 'true' && trade.id === buildNetwork()} isOpen={isOpen} marketId={market.marketId} yesPrice={v2YesProb} />

              <details id="proof" className="group/proof scroll-mt-20 rounded-2xl border border-rule/80 bg-panel shadow-card dark:shadow-none" open={resolved || undefined}>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta [&::-webkit-details-marker]:hidden">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <ShieldCheck aria-hidden size={16} className="shrink-0 text-ink-2" />
                    <span className="font-medium text-ink">Proof and contracts</span>
                    <Chip>{versionBadge(isV2, market.proof?.tradingCutoff, isV3)}</Chip>
                    <span className="hidden truncate text-sm text-ink-3 sm:inline">Resolution terms, on-chain commitments and addresses</span>
                  </span>
                  <ChevronDown aria-hidden size={16} className="shrink-0 text-ink-3 transition-transform duration-200 group-open/proof:rotate-180" />
                </summary>
                <div className="space-y-6 border-t border-rule px-5 py-5 text-sm">
                  <div className="space-y-2">
                    <h3 className="flex items-center gap-2 font-medium text-ink"><Gavel aria-hidden size={15} /> Resolution terms</h3>
                    <div className="space-y-2 rounded-lg bg-sunken p-4 text-[13px] leading-relaxed text-ink">
                      <p>
                        {isV2
                          ? market.proof?.externalSettlement
                            ? `This V2 market mirrors ${market.proof.externalSettlement.source} market ${market.proof.externalSettlement.externalMarketId}. The source URL and resolution-source commitment are recorded for proof-first review; YES/NO payouts still follow the final V2 oracle result.`
                            : `This ${isV3 ? 'V3' : 'V2'} market is governed by category policy ${market.proof?.categoryId}.${market.proof?.categoryVersion}, oracle policy ${market.proof?.oraclePolicyId}.${market.proof?.oraclePolicyVersion}, and the resolution-source commitment stored on-chain. YES/NO token settlement follows the final oracle result.`
                          : market.category === 'crypto'
                          ? `The owner resolver verifies the configured market-data observation after the cutoff time. The question result is YES when the stated threshold condition is met and NO otherwise. YES shares win on a YES result and NO shares on a NO result. (On chain this V1 contract records the sides as Follow = ${followToken}, Fade = ${followToken === 'YES' ? 'NO' : 'YES'}.)`
                          : `The owner resolver checks the exact API-Football fixture recorded when this market was created. The question result uses the final 90-minute plus stoppage-time score. YES shares win on a YES result and NO shares on a NO result. (On chain this V1 contract records the sides as Follow = ${followToken}, Fade = ${followToken === 'YES' ? 'NO' : 'YES'}.)`}
                      </p>
                      <p className="border-t border-rule pt-2 text-xs text-ink-2">
                        Expected source: <span className="text-ink">{intentSource?.name || market.resolution_source || (market.category === 'football' ? 'API-Football' : isV2 ? 'CoinGecko' : 'CoinGecko / Binance')}</span>
                      </p>
                    </div>
                  </div>

                  {resolved && (
                    <div className="space-y-2">
                      <h3 className="flex items-center gap-2 font-medium text-ink"><ShieldCheck aria-hidden size={15} /> Recorded settlement evidence</h3>
                      {resolutionEvidence ? (
                        <dl className="grid gap-3 rounded-lg bg-sunken p-4 text-xs sm:grid-cols-2">
                          <div><dt className="text-ink-2">Provider</dt><dd className="mt-1 break-words text-ink">{resolutionEvidence.provider || 'Not recorded'}</dd></div>
                          <div><dt className="text-ink-2">Observed value</dt><dd className="mt-1 break-words font-mono text-ink">{resolutionEvidence.observedValue || 'Not recorded'}</dd></div>
                          <div><dt className="text-ink-2">AI prediction</dt><dd className="mt-1 text-ink">{resolutionEvidence.prediction || 'Not recorded'}</dd></div>
                          <div><dt className="text-ink-2">Question result</dt><dd className="mt-1 text-ink">{resolutionEvidence.questionResult || 'Not recorded'}</dd></div>
                          <div className="sm:col-span-2"><dt className="text-ink-2">Resolution decision</dt><dd className="mt-1 break-words text-ink">{resolutionEvidence.decisionReason || 'Authoritative on-chain settlement.'}</dd></div>
                          <div><dt className="text-ink-2">Observed at</dt><dd className="mt-1 text-ink">{resolutionEvidence.observedAt ? formatDateTime(resolutionEvidence.observedAt) : 'Not recorded'}</dd></div>
                          <div><dt className="text-ink-2">Recorded at</dt><dd className="mt-1 text-ink">{formatDateTime(resolutionEvidence.recordedAt)}</dd></div>
                          {resolutionEvidence.transactionHash && (
                            <div className="sm:col-span-2">
                              <InkLink href={`/transaction/${resolutionEvidence.transactionHash}`}>Verify the resolution transaction</InkLink>
                            </div>
                          )}
                        </dl>
                      ) : (
                        <p className="rounded-lg bg-sunken p-4 text-xs text-ink-2">
                          No structured off-chain evidence record is stored for this settlement. The on-chain outcome remains authoritative.
                        </p>
                      )}
                    </div>
                  )}

                  <div className="space-y-2">
                    <h3 className="font-medium text-ink">Contracts</h3>
                    <ul className="divide-y divide-rule rounded-lg border border-rule">
                      {[
                        { label: isV2 ? 'Market contract' : 'Contract', value: isV2 ? market.proof?.marketAddress : ARCSIGNAL_ADDRESS },
                        ...(isV2 && market.proof ? [
                          { label: 'AMM', value: market.proof.ammAddress },
                          { label: 'YES token', value: market.proof.yesTokenAddress },
                          { label: 'NO token', value: market.proof.noTokenAddress },
                        ] : []),
                      ].filter((row): row is { label: string; value: string } => typeof row.value === 'string' && row.value.length > 0).map((row) => (
                        <li key={row.label} className="flex items-center gap-3 px-3 py-2.5">
                          <span className="w-28 shrink-0 text-xs text-ink-2">{row.label}</span>
                          <code className="min-w-0 flex-1 truncate font-mono text-xs text-ink" title={row.value}>{row.value}</code>
                          <CopyButton value={row.value} label={`${row.label} address`} />
                          {/^0x[a-fA-F0-9]{40}$/.test(row.value) && (
                            <a href={`${trade.explorer}/address/${row.value}`} target="_blank" rel="noopener noreferrer" aria-label={`${row.label} on the Arc explorer`}
                              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-rule text-ink-2 transition-colors hover:border-rule-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
                              <ExternalLink aria-hidden size={14} />
                            </a>
                          )}
                        </li>
                      ))}
                    </ul>
                    <dl className="grid gap-3 text-xs sm:grid-cols-2">
                      <div className="rounded-lg bg-sunken p-3">
                        <dt className="text-ink-2">Trading fee</dt>
                        <dd className="mt-1 font-mono text-ink num">{isV2 ? `${((v2ProtocolFeeBps + v2LpFeeBps) / 100).toFixed(2)}% total` : '0.00 USDC (0%)'}</dd>
                        <dd className="mt-0.5 text-ink-3">{isV2 ? `Fee version ${market.proof?.feeVersion ?? 'not indexed'}: ${v2ProtocolFeeBps} bps protocol + ${v2LpFeeBps} bps liquidity providers.` : 'No protocol fee charged by the deployed contract.'}</dd>
                      </div>
                      {isV2 && (
                        <div className="rounded-lg bg-sunken p-3">
                          <dt className="text-ink-2">AMM reserves</dt>
                          <dd className="mt-1 font-mono text-ink num">YES {formatMarketDetailUSDC(toHumanUsdcNumber(v2Reserves?.[0] ?? 0n))} · NO {formatMarketDetailUSDC(toHumanUsdcNumber(v2Reserves?.[1] ?? 0n))}</dd>
                          {address && <dd className="mt-0.5 text-ink-3">Your tokens: YES {formatMarketDetailUSDC(toHumanUsdcNumber(v2YesBalance))} · NO {formatMarketDetailUSDC(toHumanUsdcNumber(v2NoBalance))}</dd>}
                        </div>
                      )}
                    </dl>
                    <p className="text-xs text-ink-3"><InkLink href="/docs/contracts">How Probex contracts work</InkLink></p>
                  </div>

                  {isV2 && market.proof && (
                    <div className="space-y-2">
                      <h3 className="font-medium text-ink">{isV3 ? 'V3' : 'V2'} proof commitments</h3>
                      <dl className="grid gap-3 rounded-lg bg-sunken p-4 text-xs sm:grid-cols-2">
                        <div><dt className="text-ink-2">Category policy</dt><dd className="mt-1 font-mono text-ink">{market.proof.categoryId}.{market.proof.categoryVersion}</dd></div>
                        <div><dt className="text-ink-2">Oracle policy</dt><dd className="mt-1 font-mono text-ink">{market.proof.oraclePolicyId}.{market.proof.oraclePolicyVersion}</dd></div>
                        <div><dt className="text-ink-2">State</dt><dd className="mt-1 font-mono text-ink">{market.status} / {market.proof.oracleState}</dd></div>
                        <div><dt className="text-ink-2">Dispute window</dt><dd className="mt-1 font-mono text-ink">{market.proof.liveness ? `${Math.round(market.proof.liveness / 60)} min` : 'Not indexed'}</dd></div>
                        <div><dt className="text-ink-2">Final result</dt><dd className="mt-1 font-mono text-ink">{market.outcome ?? 'Pending'}</dd></div>
                        <div><dt className="text-ink-2">Indexed through block</dt><dd className="mt-1 font-mono text-ink">{market.proof.indexedThroughBlock ?? 'Pending'}</dd></div>
                        <div className="sm:col-span-2"><dt className="text-ink-2">Resolution source commitment</dt><dd className="mt-1 break-all font-mono text-ink">{market.proof.resolutionSourceHash}</dd></div>
                        <div className="sm:col-span-2"><dt className="text-ink-2">Terms hash</dt><dd className="mt-1 break-all font-mono text-ink">{market.proof.termsHash}</dd></div>
                        <div className="sm:col-span-2"><dt className="text-ink-2">Ancillary data hash</dt><dd className="mt-1 break-all font-mono text-ink">{market.proof.ancillaryDataHash}</dd></div>
                        {market.proof.externalSettlement && (
                          <>
                            <div><dt className="text-ink-2">External source</dt><dd className="mt-1 uppercase text-ink">{market.proof.externalSettlement.source}</dd></div>
                            <div><dt className="text-ink-2">External status</dt><dd className="mt-1 text-ink">{market.proof.externalSettlement.status}</dd></div>
                            <div className="sm:col-span-2"><dt className="text-ink-2">Source URL</dt><dd className="mt-1 break-all"><InkLink href={market.proof.externalSettlement.sourceUrl} external>{market.proof.externalSettlement.sourceUrl}</InkLink></dd></div>
                            <div><dt className="text-ink-2">Source result</dt><dd className="mt-1 text-ink">{market.proof.externalSettlement.sourceOutcome ?? 'Pending or not reported'}</dd></div>
                            <div><dt className="text-ink-2">Source checked</dt><dd className="mt-1 text-ink">{market.proof.externalSettlement.sourceOutcomeObservedAt ? formatDateTime(market.proof.externalSettlement.sourceOutcomeObservedAt) : 'Pending'}</dd></div>
                          </>
                        )}
                        <div className="sm:col-span-2"><dt className="text-ink-2">Market ID</dt><dd className="mt-1 break-all font-mono text-ink">{market.marketId}</dd></div>
                      </dl>
                    </div>
                  )}
                </div>
              </details>
            </div>

            <aside className="sticky top-20 hidden max-h-[calc(100dvh-6rem)] overflow-y-auto overscroll-contain rounded-[24px] scroll-quiet lg:block" aria-label="Trade">
              <TradePanel title={panelTitle} subtitle={panelSubtitle} needsSignIn={needsSignIn} onSignIn={requestSignIn}>
                {tradeControls}
              </TradePanel>
            </aside>
          </div>
        </div>
      </PageContainer>

      <MobileTradeBar
        yes={priceModel.tokenPrice('YES') ?? null}
        no={priceModel.tokenPrice('NO') ?? null}
        label={isOpen ? 'Trade' : resolved ? 'Settlement' : 'Details'}
        onOpen={() => setTradeSheetOpen(true)}
      />
      <Sheet open={tradeSheetOpen && !tradeOverlayOpen} onClose={() => setTradeSheetOpen(false)} title={panelTitle} description={panelSubtitle}>
        <div className="space-y-5">
          {needsSignIn && (
            <Button size="lg" className="w-full" onClick={() => { setTradeSheetOpen(false); requestSignIn(); }}>Sign in to trade</Button>
          )}
          {tradeControls}
        </div>
      </Sheet>

      {/* Dedicated Market Detail Stake Modal */}
      {stakeModalSide !== null && !isV2 && (
        <StakeModal
          market={market}
          side={stakeModalSide}
          isOpen={true}
          onClose={() => setStakeModalSide(null)}
        />
      )}

      {/* V2 AMM Position Modal */}
      {isV2 && v2TradeSide !== null && trade.accounts && v2MarketAddress && (
        <AccountTradeModal
          marketAddress={v2MarketAddress}
          question={market.title}
          initialBuyYes={sideBuysYes(v2TradeSide, market.agentPick)}
          initialAmount={quickBetLimit ?? undefined}
          onClose={() => {
            setV2TradeSide(null);
            setQuickBetLimit(null);
            void afterTrade.confirmed(null);
          }}
        />
      )}
      {isV2 && v2TradeSide !== null && !trade.accounts && (
        <ExternalV2PositionModal
          market={toLiveMarketFromV2(market, priceModel.kind === 'v2-price' ? priceModel.yesShare : null)}
          initialSide={v2TradeSide}
          aiPick={aiPick}
          quickBetLimit={quickBetLimit ?? undefined}
          onClose={() => {
            setV2TradeSide(null);
            setQuickBetLimit(null);
            void afterTrade.confirmed(null);
          }}
        />
      )}

      {v3Trade && v2MarketAddress && (
        <MarketTradeSheet
          marketAddress={v2MarketAddress}
          question={market.title}
          initial={v3Trade}
          onClose={() => {
            setV3Trade(null);
            void afterTrade.confirmed(null);
          }}
        />
      )}

      {seedOpen && seedAddresses && (
        <PoolSeedSheet
          marketAddress={seedAddresses.market}
          ammAddress={seedAddresses.amm}
          question={market.title}
          canAdd={canAddSeed}
          onClose={() => {
            setSeedOpen(false);
            void afterTrade.confirmed(null);
          }}
        />
      )}

      {isV2 && sellOpen && v2MarketAddress && v2AmmAddress && trade.accounts && (
        <AccountSellModal
          marketAddress={v2MarketAddress}
          ammAddress={v2AmmAddress}
          question={market.title}
          onClose={() => {
            setSellOpen(false);
            void afterTrade.confirmed(null);
          }}
        />
      )}
      {isV2 && (walletSellOpen || (sellOpen && !trade.accounts)) && v2MarketAddress && v2AmmAddress && (
        <SellPositionModal
          marketAddress={v2MarketAddress}
          ammAddress={v2AmmAddress}
          question={market.title}
          onClose={() => {
            setSellOpen(false);
            setWalletSellOpen(false);
            void afterTrade.confirmed(null);
          }}
        />
      )}
    </>
  );
}
