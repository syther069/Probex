<div align="center">

<img src="public/logo.svg" alt="Probex logo" width="88" height="88">

# Probex

**The crowd's price. The AI's forecast. One clear answer.**

A prediction market on Arc where people trade YES or NO on real-world events in USDC,<br>
with an evidence-based AI forecast next to the market price.

[![CI](https://github.com/syther069/Probex/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/syther069/Probex/actions/workflows/test.yml)
![Network: Arc Testnet](https://img.shields.io/badge/network-Arc_Testnet-2A4A3A)
![Settled in USDC](https://img.shields.io/badge/settled_in-USDC-2775CA)
![Next.js 16](https://img.shields.io/badge/Next.js-16-black)
![Solidity 0.8.35](https://img.shields.io/badge/Solidity-0.8.35-363636)

[**Open the app**](https://theprobex.xyz/markets) · [Documentation](https://theprobex.xyz/docs) · [Analytics](https://theprobex.xyz/analytics) · [Settlement rules](public/oracle-rules-event-v2.json) · [Security](SECURITY.md)

<br>

<img src="public/screenshots/probex-home.webp" alt="Probex home page with a live market, its YES and NO prices and the AI forecast" width="100%">

</div>

> [!IMPORTANT]
> Probex runs on Arc mainnet with real USDC and on Arc Testnet with test USDC, which has no real value. The contracts have not had an external audit. On mainnet you can lose what you put in, so its contract has low permanent limits: 10 USDC for one order, 25 in one market, 50 in all markets.

## Why Probex

Most prediction markets show one number: what traders think. Probex adds a second opinion and keeps score.

| | What it means |
|---|---|
| **Crowd and AI, side by side** | Each market shows its price and, where one has been made, an AI forecast with its sources. You see the gap before you trade. |
| **X Intents** | Probex scans live debates on X and drafts clear YES or NO questions from them. A person approves every market before it opens. |
| **Rules first, trading second** | Every event market names one official source, one exact rule and a deadline. A hash of those terms is stored on-chain when the market is created and cannot change. |
| **Built to resist insiders** | Probex avoids questions that one company or a few insiders can decide or already know. AI markets settle from public benchmarks, regulators or courts. |
| **A public track record** | The Analytics page compares X, the market and the AI with the final result, including the forecasts that were wrong. |
| **USDC throughout** | Trades, network fees and payouts all use USDC. There is no second token to buy. |

## See it

**Markets, sorted by where the AI and the crowd disagree most**

<img src="public/screenshots/probex-markets.webp" alt="Probex markets list showing the market price, the AI forecast and the gap between them" width="100%">

<table>
  <tr>
    <td width="50%"><strong>One market: price, forecast and trade</strong></td>
    <td width="50%"><strong>Analytics: who was right?</strong></td>
  </tr>
  <tr>
    <td><img src="public/screenshots/probex-market.webp" alt="A Probex market page with the market price, AI forecast and trade panel"></td>
    <td><img src="public/screenshots/probex-analytics.webp" alt="The Probex analytics page comparing X, the market and the AI with final results"></td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
    A["Debate on X<br>or a Probex pick"] --> B["Draft with one rule<br>and one official source"]
    B --> C["A person<br>approves it"]
    C --> D["Market opens<br>on Arc"]
    D --> E["Traders buy<br>YES or NO"]
    F["AI forecast<br>from evidence"] -.-> E
    E --> G["Result proposed<br>from the source"]
    G --> H["Dispute window"]
    H --> I["Winners claim<br>1 USDC per share"]
```

1. **Create.** A question starts from a debate on X or as a Probex pick. Automatic checks reject vague wording, weak sources and unsafe topics, then a person reviews it.
2. **Trade.** Buy YES or NO from 1 USDC. An on-chain market maker sets the price, and you can sell before trading closes.
3. **Settle.** The operator proposes the result from the source named in the market. Anyone can dispute it by posting a bond.
4. **Claim.** Each winning share pays 1 USDC from the market contract. If a market is voided, every YES and NO share pays 0.50 USDC.

### The AI forecast

One research step gathers dated evidence from the web and X. Three forecasting styles then read the same evidence:

- **Base rate:** how often do events like this happen?
- **Inside view:** what do the latest facts and the schedule say?
- **Red team:** what is the strongest case against it?

The market price is never given to the AI, so a forecast cannot copy the crowd. The three styles run on one model family, Grok, so they are not three independent opinions. A forecast informs traders and never decides a result.

### Settlement on testnet

| | Price markets | Event markets |
|---|---|---|
| Source | CoinGecko price at close | The one official page named in the market |
| Trading stops | 15 minutes before close | 60 minutes before the deadline |
| Time to dispute | 2 hours | 6 hours (24 hours for markets made before 25 December 2026) |
| If the answer is unclear | Manual review, or the market is voided | The market is voided |

Fees are 0.5% when USDC enters a market and 1% on each swap, which goes to the liquidity pool.

## Status

| | Arc Testnet (`5042002`) | Arc mainnet (`5042`) |
|---|---|---|
| Status | **Live** with test USDC | **Live** with real USDC, new and not audited by an outside firm |
| Contracts | V2.1 YES/NO markets, each with its own pool | One [exchange](src/contracts/exchange) that matches the orders of two people ([record](deployments/arc-5042-exchange-trial.json)) |
| Buy size | From 1 USDC | 1 to 10 USDC an order, 25 USDC in one market, 50 USDC in all markets |

**What to know today**

- One operator creates markets and proposes results, and one arbiter decides disputes. This is not a decentralized oracle.
- The team runs X scans and forecasts by hand, so some markets do not have a forecast yet.
- Too few markets have settled to say whether the AI or the crowd forecasts better.

**What comes next**

- [ ] Automatic forecasts for every new market
- [ ] X Intents V3: X, the AI and the market compared in one verdict
- [ ] External audit of the mainnet contract, before higher limits
- [ ] AI forecasts and passkey accounts on mainnet

## Contracts on Arc Testnet

| Contract | Address |
|---|---|
| Market factory | [`0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2`](https://explorer.testnet.arc.io/address/0x46f34037823fF79a7dcA49E0C219eb95a4d9A6B2) |
| Trade router | [`0xBb8422502bE9160C77AfD72a865C4790A0C1EB44`](https://explorer.testnet.arc.io/address/0xBb8422502bE9160C77AfD72a865C4790A0C1EB44) |
| Settlement oracle | [`0xF3c02435b3d643CcEeBE29AF45A8E4679E92CE10`](https://explorer.testnet.arc.io/address/0xF3c02435b3d643CcEeBE29AF45A8E4679E92CE10) |
| USDC | [`0x3600000000000000000000000000000000000000`](https://explorer.testnet.arc.io/address/0x3600000000000000000000000000000000000000) |

The full record, with roles, limits and bytecode hashes, is in [`deployments/arc-5042002-v2_1.json`](deployments/arc-5042002-v2_1.json). The older Follow/Fade contract stays on testnet for its past markets.

## Technology

| Layer | Built with |
|---|---|
| Chain and money | Arc, USDC, Circle Modular Wallets |
| Contracts | Solidity 0.8.35, Foundry, OpenZeppelin |
| App | Next.js 16, React 18, TypeScript, Tailwind CSS |
| Wallets and chain data | wagmi, viem, WalletConnect |
| Data | Neon Postgres as a fast copy; Arc is the source of truth |
| AI and research | xAI Grok with web and X search |

## Run it locally

Want to look at the data first? After `npm ci`, `npm run example:markets` lists every live market straight from Arc, with no key and no setup. See [examples](examples/README.md).

You need Node.js 24 and npm. [Foundry](https://getfoundry.sh) is only needed for the contracts.

```bash
git clone --recurse-submodules https://github.com/syther069/Probex.git
cd Probex
npm ci
cp .env.example .env.local
npm run dev
```

Open [localhost:3000](http://localhost:3000). The home page and the docs work right away. The Markets page says that market data is unavailable until you connect a database, which [db/README.md](db/README.md) explains. [`.env.example`](.env.example) explains each setting; fill in only what you need. Never commit private keys, tokens or a filled-in environment file.

### Checks

CI runs these on every push. The repository has more than 3,000 application tests and 280 contract tests.

```bash
npm test                 # application tests
npm run typecheck        # types
npm run lint             # code style
npm run build            # production build
npm run check:bundles    # page size limits
npm run audit:baseline   # dependency advisories
forge test               # contract tests
```

### Repository

```text
examples/           Small scripts that read Probex from Arc
content/docs/       The public documentation
src/app/            Pages and API routes
src/components/     Interface components
src/lib/            Markets, trading, forecasts, settlement and chain access
src/contracts/      Solidity: v2_1 (testnet) and v3 (mainnet)
src/__tests__/      Application tests
test/               Contract tests, including fuzz and invariant tests
script/             Contract deployment
scripts/            Operations and diagnostics
db/                 Database schema and migrations
deployments/        Deployment records
docs/mainnet/       Mainnet guide and runbooks
```

## Documentation

- **Using Probex:** [Documentation](https://theprobex.xyz/docs), [first trade](https://theprobex.xyz/docs/first-trade), [rules](https://theprobex.xyz/docs/rules), [roadmap](https://theprobex.xyz/docs/roadmap), [Privacy](PRIVACY.md), [Terms](TERMS.md)
- **Settlement:** [Event market rules](public/oracle-rules-event-v2.json)
- **Mainnet:** [Guide](docs/mainnet/README.md), [launch runbook](docs/mainnet/launch-runbook.md), [incident runbook](docs/mainnet/incident-runbook.md), [claim without the website](docs/mainnet/claim-from-the-contract.md)
- **Development:** [Contributing](CONTRIBUTING.md), [examples](examples/README.md), [database](db/README.md), [scripts](scripts/README.md)
- **Background:** [Whitepaper](WHITEPAPER.md), which describes the original Follow/Fade design

## Contributing

Ideas, bug reports and small fixes are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the setup and the checks, and the [issue forms](https://github.com/syther069/Probex/issues/new/choose) ask for what we need.

## Security

Please report vulnerabilities privately. [SECURITY.md](SECURITY.md) explains how and what to include.

## License

Copyright belongs to the Probex project contributors. No open-source license is granted unless a license file is added.

---

<div align="center">
<sub>Probex was previously called ArcSignal, and some internal names keep the old name.<br>
Probex is an independent project. It is not affiliated with or endorsed by Circle, Arc, xAI or X.<br>
AI forecasts can be wrong. Nothing here is financial advice.</sub>
</div>
