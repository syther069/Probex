# Probex: An AI-Guided On-Chain Prediction Market

**Version 1.0**

*This is the first whitepaper. It describes the first version of Probex, with Follow and Fade pools on Arc Testnet, which is closed. What Probex is today, on Arc mainnet and on Arc Testnet, is in the [docs](https://theprobex.xyz/docs).*

## Abstract
Prediction markets are widely recognized as one of the most efficient mechanisms for aggregating dispersed information and forecasting future events. However, traditional prediction markets often suffer from low liquidity, complex order-book mechanics, and a lack of baseline analytical context for casual participants. 

**Probex** combines artificial intelligence with on-chain settlement on the Arc Network. An owner-operated service uses AI and external data to frame Crypto and Sports markets and issue a baseline prediction. Participants then interact with a pari-mutuel smart contract, staking testnet USDC to either **"Follow"** (agree) or **"Fade"** (disagree) the AI's signal.

The result is a highly liquid, gamified, and frictionless prediction ecosystem that tests human intuition against machine intelligence, settled transparently on-chain.

---

## 1. Introduction
Public blockchains make contract state and payouts inspectable, while Large Language Models (LLMs) and data APIs can provide a baseline analysis. Probex currently combines those properties with an owner-controlled market and resolution service.

Probex bridges this gap. By utilizing AI (specifically powered by Google's Gemini and specialized data APIs) as the initiator of a market, we provide participants with a data-driven thesis right out of the gate. The core loop of Probex is simple:
1. **The AI analyzes** a future event (e.g., "Will Bitcoin close above $65,000 this week?" or "Who will win the upcoming Premier League match?").
2. **The owner service publishes** the AI prediction on-chain as the baseline thesis.
3. **The crowd stakes** capital on whether the AI is right (Follow) or wrong (Fade).

This model lowers the barrier to entry for everyday users, turning prediction markets from a complex trading environment into a highly engaging, social, and analytical experience.

---

## 2. Core Mechanics

### 2.1 The "Follow vs. Fade" Model
Traditional prediction markets rely on order books or automated market makers (AMMs) where users buy "YES" or "NO" shares. This often leads to slippage and requires deep liquidity to function well. 

Probex simplifies this via a binary **Follow or Fade** pari-mutuel system:
- **Follow Pool:** Participants who believe the AI's prediction is correct stake their USDC here.
- **Fade Pool:** Participants who believe the AI's prediction is incorrect (or who have contrarian alpha) stake their USDC here.

### 2.2 Pari-Mutuel Settlement
Odds are not fixed; they are dynamically determined by the ratio of capital in the Follow and Fade pools. 

When a market resolves, the smart contract checks the real-world outcome. The losing pool's capital is distributed entirely to the winning pool, pro-rata based on individual stake size. 

* **Example:**
  * AI predicts Team A will win.
  * The Follow Pool has 10,000 USDC.
  * The Fade Pool has 30,000 USDC.
  * If Team A wins, the AI was right. The Follow Pool participants split the total 40,000 USDC (a 4x return on their stake).
  * This mechanism naturally rewards contrarian thinkers who correctly fade the AI when the crowd blindly follows it, creating a self-balancing and efficient market.

---

## 3. Architecture and Technology Stack

Probex is built for speed, transparency, and user experience, utilizing a modern Web3 stack.

### 3.1 Smart Contracts (Arc Network)
All financial logic is handled by immutable smart contracts deployed on the **Arc Testnet** (progressing to Mainnet). 
- **Settlement Asset:** All bets are denominated in **USDC**, eliminating the volatility risk associated with native protocol tokens during the prediction lifecycle.
- **Security:** The `ARCSignal.sol` contract escrows USDC, tracks stakes, and calculates payouts. Creation, resolution, and cancellation remain owner-controlled, and the repository has no professional audit report.

### 3.2 The Off-Chain Engine
To provide a frictionless Web2-like experience without compromising Web3 settlement:
- **Next.js & React:** Powers a lightning-fast, responsive frontend.
- **Neon PostgreSQL:** Indexes on-chain events and caches market data for responsive reads. When the index is unavailable, the application uses a bounded Arc Multicall snapshot rather than unbounded RPC scans.
- **AI Oracles (Gemini & API Integrations):** The backend periodically triggers AI agents to ingest real-time market data, sentiment, or sports statistics (e.g., via API-Football) to formulate predictions and open new markets on-chain.

### 3.3 Wallet Onboarding
Probex uses **wagmi** and viem to connect injected EVM wallets and submit testnet transactions. Circle Bridge Kit reuses that connected wallet provider for cross-chain USDC funding.

---

## 4. Ecosystem & Tokenomics

### 4.1 The Settlement Layer
Probex intentionally uses an established stablecoin (USDC) for all market staking. We believe users should speculate on the *outcome* of an event, not on the underlying currency of the platform.

### 4.2 Prediction Pass Roadmap
The repository includes an experimental **Prediction Pass** ERC-721 contract, but it is not part of the currently verified Probex testnet product. A future release may use it for:
- **Deep AI Rationale:** While casual users see the AI's final prediction, Pass holders can view the full reasoning, sentiment analysis, and data weights the AI used to reach its conclusion.
- **Early Market Access:** Pass holders may get a time-advantage to stake in high-conviction pools before they are opened to the general public.
- **Protocol Benefits:** Potential future benefits defined only after the Mainnet economics are finalized.

---

## 5. Roadmap

**Phase 1: Arc Testnet Launch**
- Deployment of core Follow/Fade smart contracts.
- Integration of Gemini AI for Crypto market predictions.
- Integration of Football APIs for sports predictions.
- Community testing and UI/UX refinement.

**Phase 2: Mainnet & Decentralized Oracles**
- Deployment on Arc Mainnet.
- Transitioning market resolution from centralized administrative execution to a decentralized oracle network (e.g., Chainlink or a custom optimistic oracle) to ensure trustless resolution.
- Launch of the Prediction Pass NFT mint.

**Phase 3: Agentic Expansion**
- Introduction of specialized AI agents (e.g., a "DeFi Agent", a "Macro Agent", an "Esports Agent"), allowing users to follow or fade specific AI personalities with proven track records.
- User-generated markets with AI-assisted odds framing.

---

## 6. Conclusion
Probex is not just another prediction market; it is an experiment in human-computer interaction and behavioral economics. By providing a baseline AI thesis, we solve the "blank canvas" problem of traditional prediction markets, instantly polarizing participants into two camps: the Followers and the Faders. 

Probex is an experimental testnet arena for comparing human judgment with an AI baseline. Its current trust assumptions, external data dependencies, and contract risks are documented in the product and repository.

---
*Disclaimer: The version described here ran on Arc Testnet. The smart contracts are unaudited and this whitepaper is for informational purposes only. It does not constitute financial advice.*
