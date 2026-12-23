export type MarketCategory = 'football' | 'crypto' | 'sports' | 'politics' | 'technology' | 'economics' | 'culture';
export type CryptoSubType = 'price' | 'listing' | 'onchain';
export type StakeSide = 0 | 1;

export interface Market {
  marketId: string;
  /** The Arc network the market is on. Unset for V1 markets, which are on the build network. */
  network?: import('@/lib/networks').NetworkId;
  protocolVersion?: 1 | 2;
  contractAddress?: string;
  proof?: {
    marketAddress?: string;
    /** V2.1 only: seconds before close when trading stops, and when the market was closed early (rebuild Phase 4). */
    tradingCutoff?: number | null;
    closedEarlyAt?: number | null;
    ammAddress?: string;
    yesTokenAddress?: string;
    noTokenAddress?: string;
    collateralAddress?: string;
    oracleAdapterAddress?: string;
    categoryId?: number;
    categoryVersion?: number;
    oraclePolicyId?: number;
    oraclePolicyVersion?: number;
    feeVersion?: number;
    metadataSchemaVersion?: number;
    termsHash?: string;
    resolutionSourceHash?: string;
    ancillaryDataHash?: string;
    metadataURI?: string;
    liveness?: number;
    voidAfter?: number;
    oracleState?: string;
    oracleRequestKey?: string | null;
    resolutionRequestedAt?: number | null;
    indexedThroughBlock?: string;
    externalSettlement?: {
      liveMarketId: string;
      source: string;
      externalMarketId: string;
      sourceUrl: string;
      resolutionSource?: string;
      status: string;
      sourceOutcome?: 'YES' | 'NO' | 'UNDETERMINED';
      sourceOutcomeObservedAt?: string;
      createTxHash?: string;
      errorMessage?: string;
    };  };
  category: MarketCategory;
  subType?: CryptoSubType;
  /** Set when the market was drafted from an X trend and approved by an operator. */
  trend?: import('@/lib/trend-drafts-shared').TrendInfo | null;
  title: string;
  description: string;
  agentPick: string;
  agentId: string;
  confidence: number;
  probability?: number;
  /**
   * True only when the analysis is a real ArcSignal forecast. Mirrored venue markets and the old keyword heuristic
   * carry a pick/confidence that is not AI output; agentPick then only names the V1 follow side.
   */
  hasForecast?: boolean;
  /** Agents on the AI pick's side out of all agents; family is set when every agent is one model family. */
  agreement?: { agree: number; total: number; family: string | null };
  summary?: string;
  bull_case?: string;
  bear_case?: string;
  keyFactors: string[];
  data_sources?: string[];
  volume?: number;
  participants?: number;
  followPool: number;
  fadePool: number;
  followPoolRaw?: string;
  fadePoolRaw?: string;
  resolutionTime: number;
  resolved: boolean;
  status?: 'DRAFT' | 'OPEN' | 'CLOSED' | 'PENDING_RESOLUTION' | 'RESOLVED' | 'VOIDED';
  outcome?: string;
  resolution_source?: string;
  resolution_price?: number;
  resolution_timestamp?: number;
  resolution_reason?: string;
  league?: string;
  homeTeam?: string;
  awayTeam?: string;
  homeScore?: number;
  awayScore?: number;
  createdAt: string;
}

export interface Stake {
  id: string;
  marketId: string;
  walletAddress: string;
  side: StakeSide;
  amountUsdc: number;
  txHash: string;
  outcome?: string;
  pnl?: number;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  walletAddress: string;
  username?: string;
  avatarUrl?: string;
  totalStaked: number;
  winRate: number;
  netProfit: number;
  marketsEntered: number;
}

export interface UserProfile {
  walletAddress: string;
  username: string;
  bio: string;
  avatarUrl: string;
  joinedAt: string;
  winRate: number;
  totalStaked: number;
  netProfit: number;
  marketsEntered: number;
  currentStreak: number;
  nftMinted: boolean;
}

export interface LiveMatch {
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  minute: number;
}
