# Probex Documentation

The Probex documentation source lives in [`content/docs`](./content/docs) and is published as a dedicated, structured experience under the `/docs` route in the web application.

> **Status Notice**: Probex is experimental software on Arc Testnet (Chain ID `5042002`). The legacy address configured by default is unaudited, uses owner-controlled resolution, requires manual claims, and has no cancellation-refund path. The checked-in contract revision adds refunds, pausing, safer token transfers, input limits, and reentrancy protection, but those protections apply only after that revision is deployed and selected with `NEXT_PUBLIC_ARCSIGNAL_CONTRACT_ADDRESS`. Public developer APIs, decentralized resolution, and mainnet operation remain roadmap items.

## Circle Bridge Kit funding (switched off)

> Off since 26 December 2026: `BRIDGE_ENABLED` in `src/lib/links.ts`. While it is off, testnet links to Circle's faucet and mainnet offers no funding window. The text below describes the feature when it is on.

Probex uses Circle's focused `@circle-fin/bridge-kit` with
`@circle-fin/adapter-viem-v2` for browser-wallet USDC funding. The in-app funding modal estimates and bridges
testnet USDC from Ethereum Sepolia, Base Sepolia, or Arbitrum Sepolia into the
connected address on Arc Testnet through Circle CCTP. Arc Testnet is the fixed
destination; bridging from Arc back to the same chain is intentionally not
offered.

The destination uses Circle's Forwarding Service. Circle submits the Arc mint
transaction and deducts the disclosed forwarding fee included in the estimate,
so a new wallet can receive its first Arc USDC without already holding USDC for
Arc gas.

The bridge flow does not require a Circle API key or entity secret. The browser
wallet signs every approval, burn, and destination transaction. Never expose a
Circle API key, entity secret, or wallet private key through a `NEXT_PUBLIC_`
variable. `NEXT_PUBLIC_ARC_TESTNET_RPC_URL` optionally overrides the public Arc
RPC used by the existing wallet and contract clients.

wagmi remains the connection and React contract-state layer for Probex.
Project-local viem helpers continue to approve USDC to `ARCSIGNAL_ADDRESS` and
call `stake(marketId, side, amount)`; Circle Bridge Kit only owns funding and bridging. The wagmi configuration is isolated in
`src/lib/wallet-config.ts`, while Circle-specific imports are isolated in
`src/lib/circle-app-kit.ts`.

---

## Documentation Structure

Browse the documentation in the running app at `/docs` or directly in the markdown source files:

### Overview
- **[Overview](./content/docs/index.md)** (`/docs`) — Three guided paths: Predictors, Protocol Observers, and Builders.
- **[How Probex Works](./content/docs/how-it-works.md)** (`/docs/how-it-works`) — High-level protocol loop, AI signals, pari-mutuel mechanics, resolution, and claims.

### Getting Started
- **[Getting Started](./content/docs/getting-started.md)** (`/docs/getting-started`) — Network configuration, wallet setup, USDC-native network fees, and Arc Testnet faucet.
- **[First Prediction](./content/docs/first-prediction.md)** (`/docs/first-prediction`) — Step-by-step walkthrough of staking USDC on Follow or Fade.

### Mechanics
- **[Follow vs Fade](./content/docs/follow-vs-fade.md)** (`/docs/follow-vs-fade`) — Mechanics of agreeing with or fading the AI signal.
- **[Odds & Payouts](./content/docs/odds-and-payouts.md)** (`/docs/odds-and-payouts`) — Pari-mutuel multipliers, pool dynamics, and payout formulas.
- **[Market Lifecycle](./content/docs/market-lifecycle.md)** (`/docs/market-lifecycle`) — State transitions from Open to Locked, Resolved, and Claimed.
- **[Resolution & Claims](./content/docs/resolution-and-claims.md)** (`/docs/resolution-and-claims`) — Owner-controlled settlement and manual winnings claims.

### Protocol & AI
- **[AI Signals](./content/docs/ai-signals.md)** (`/docs/ai-signals`) — AI agent signal generation, conviction scores, and separation from settlement authority.

### Architecture & APIs
- **[Smart Contracts](./content/docs/contracts.md)** (`/docs/contracts`) — Arc Testnet deployed addresses, verified ABI, and contract security properties.
- **[Public API (Planned)](./content/docs/api.md)** (`/docs/api`) — Planned developer API reference, current internal REST endpoints, and Arc one-confirmation indexing.

### Trust, Security & Reference
- **[Security & Risks](./content/docs/security-and-risks.md)** (`/docs/security-and-risks`) — Comprehensive disclosure of smart contract, oracle, operational, and capital risks.
- **[Glossary](./content/docs/glossary.md)** (`/docs/glossary`) — Standardized protocol terminology.
