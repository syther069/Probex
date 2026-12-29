export type MarketCategory = 'CRYPTO' | 'FOOTBALL' | 'SPORTS' | 'POLITICS' | 'TECHNOLOGY' | 'ECONOMICS' | 'CULTURE';
export type MarketOutcome = 'FOLLOW' | 'FADE' | 'PENDING' | 'UNRESOLVED' | 'CANCELLED';
export type MarketStatus = 'DRAFT' | 'OPEN' | 'CLOSED' | 'PENDING_RESOLUTION' | 'RESOLVED' | 'VOIDED';

export interface AIAnalysis {
  provenance?: { provider: string; model: string; version: string | null; raw: string; generatedAt: string;
    versionSource?: 'provider-version' | 'provider-model-id'; systemFingerprint?: string | null; responseId?: string | null };
  confidenceRange?: [number, number];
  /** Live X / web sources Grok cited for this forecast (receipts). */
  citations?: { url: string; title: string | null; kind: 'x' | 'web' }[];
  probability: number;
  confidence: number;
  prediction: 'YES' | 'NO';
  /** Event markets (ENABLE_EVENT_FORECASTS): how many agents sit on the pick's side, and the model family if only one. */
  agreement?: { agree: number; total: number; family: string | null };
  /** Mirrored venue markets only: the venue, its YES price (0–1) and the on-chain thesis side. Not AI output. */
  source?: string;
  venuePrice?: number | null;
  thesisSide?: 'YES' | 'NO';
  summary: string;
  bullCase: string;
  bearCase: string;
  keyFactors: string[];
  riskFactors?: string[];
  sources: string[];
  generatedAt: string;
  oracle?: {
    version?: number;
    settlementModel?: string;
    provider?: string;
    [key: string]: unknown;
  };
}

export interface Market {
  marketId: string;
  /** The Arc network the market is on. Unset for V1 markets, which are on the build network. */
  network?: import('./networks').NetworkId;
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
  resolutionTime: number;
  followPool: bigint;
  fadePool: bigint;
  resolved: boolean;
  outcome: MarketOutcome;
  status: MarketStatus;
  resolvedAt?: number;
  openedAt?: number;
  closedAt?: number;
  resolutionReason?: string;
  // AI analysis stored in memory cache, not on-chain
  analysis?: AIAnalysis;
  question?: string;
}

export interface SerializableMarket extends Omit<Market, 'followPool' | 'fadePool'> {
  followPool: string;
  fadePool: string;
  /** Mainnet only: prices of orders that wait, from the exchange. Null where nobody waits. */
  exchange?: { yesPrice: number | null; buyYesCents: number | null; buyNoCents: number | null; /** Trading ended without a single match, so there is nothing to settle. */ unused: boolean };
}

export interface UserPosition {
  marketId: string;
  followStake: bigint;
  fadeStake: bigint;
  claimed: boolean;
}
