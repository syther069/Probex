<div align="center">

<img src="public/logo.svg" alt="Probex logo" width="88" height="88">

# Probex

**Prediction markets with a second opinion.**

Trade YES or NO on real-world events in USDC on Arc,<br>
with an evidence-based AI forecast next to every price that has one.

[![CI](https://github.com/syther069/Probex/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/syther069/Probex/actions/workflows/test.yml)
![Network: Arc mainnet](https://img.shields.io/badge/network-Arc_mainnet-2A4A3A)
![Settled in USDC](https://img.shields.io/badge/settled_in-USDC-2775CA)
![Solidity 0.8.35](https://img.shields.io/badge/Solidity-0.8.35-363636)
![Rust](https://img.shields.io/badge/matching_engine-Rust-B7410E)

[**Launch app**](https://theprobex.xyz/markets) · [Documentation](https://theprobex.xyz/docs) · [Architecture](docs/architecture.md) · [Contract](https://explorer.arc.io/address/0x455C493621c1e1F787Ff966cC77b13bB052067a4) · [Security](SECURITY.md)

<br>

<img src="public/screenshots/probex-home.webp" alt="The Probex home page on Arc mainnet with a live market and its AI forecast" width="100%">

</div>

> [!IMPORTANT]
> Probex is live on Arc mainnet with real USDC. The contract is new and has not had an external audit, so its limits are low: 50 USDC for one order, 100 in one market, 250 in all markets. Trade only what you can afford to lose.

## Overview

A prediction market usually shows one number: what traders think. Probex puts a second one beside it, an AI forecast with its sources, and keeps a public record of which was closer.

| | |
|---|---|
| **Your USDC stays with you** | An order is a signature. Funds leave your wallet only when somebody takes the other side, and then the contract holds them, not us. |
| **One contract for every market** | A market is the hash of its question, rule, source and times. Nobody can change those terms after the first signature, including us. |
| **Independent forecasts** | Several AI agents read the same evidence and never see the market price, so a forecast cannot copy the crowd. |
| **Open settlement** | Every result comes from the source named in the market. Anyone can dispute it for at least 24 hours. |
| **Automatic payouts** | Winners are paid straight to their wallets. If our servers are down, anyone can start the payout on Arc. |
| **USDC for everything** | Trades, fees and network costs are all in USDC. There is no other token. |

<table>
  <tr>
    <td width="50%"><img src="public/screenshots/probex-market.webp" alt="A Probex market page with the AI forecast, the reasons of each agent and the trade panel"></td>
    <td width="50%"><img src="public/screenshots/probex-markets.webp" alt="The Probex markets list on Arc mainnet"></td>
  </tr>
  <tr>
    <td align="center"><sub>One market: price, forecast and trade</sub></td>
    <td align="center"><sub>Open markets, sorted by the gap between the AI and the crowd</sub></td>
  </tr>
</table>

## How it works

```mermaid
flowchart TB
    A["Trader A signs<br>YES at 60¢"] --> M["Matching engine"]
    B["Trader B signs<br>NO at 40¢"] --> M
    M --> C["Exchange on Arc locks 1 USDC"]
    C --> R["Result, open to dispute"]
    R --> P["Winner gets 1 USDC"]
```

1. **Sign.** You choose YES or NO, a price and an amount, and sign an EIP-712 order. Signing is free.
2. **Match.** The engine finds the other side and sends both orders to the contract, which checks everything again. A buy of YES and a buy of NO that add up to 1 USDC create a new pair.
3. **Settle.** After the close, a result is proposed from the market's source. Anyone can dispute it with a bond, and an arbiter then decides.
4. **Get paid.** Each winning token pays 1 USDC. If a market is cancelled, every token pays 0.50 USDC.

The engine can delay or refuse an order. It cannot change one, trade without a signature or move funds. [Architecture](docs/architecture.md) explains each part and what it is trusted with.

## Mainnet deployment

| | |
|---|---|
| Network | Arc mainnet, chain ID `5042` |
| Exchange | [`0x455C493621c1e1F787Ff966cC77b13bB052067a4`](https://explorer.arc.io/address/0x455C493621c1e1F787Ff966cC77b13bB052067a4) |
| Created in | Block `39425319`, [transaction](https://explorer.arc.io/tx/0x9dfb628c4bced346588fb07eb9fcc94b14bea0c2bdfe66903c09fb1284c58859) |
| Collateral | USDC, [`0x3600000000000000000000000000000000000000`](https://explorer.arc.io/address/0x3600000000000000000000000000000000000000) |
| Source | [`src/contracts/exchange`](src/contracts/exchange) |
| Record | [`deployments/arc-5042-exchange-opening.json`](deployments/arc-5042-exchange-opening.json) |

The contract is not upgradeable. These are its rules:

| Rule | Now | Permanent maximum |
|---|---|---|
| One order | 50 USDC | 100 USDC |
| One market | 100 USDC | 250 USDC |
| All markets together | 250 USDC | 1,000 USDC |
| Trading fee, paid by the newer order of a match | 1% | 2% |
| Time to dispute a result | 24 hours or more | 7 days |

Raising a limit takes two signatures and a public delay of 2 days. The smallest buy is 0.10 USDC.

**Who holds which role**

| Role | Address | Can do |
|---|---|---|
| Admin and treasury | [Safe, 2 of 3](https://explorer.arc.io/address/0x112199Fd2F2Ec07539F2A30103e989176ec149a5) | Assign roles, raise limits after 2 days, receive fees |
| Arbiter | [Safe, 2 of 3](https://explorer.arc.io/address/0x53d093D7fB78B1642CB2D46Aaee040572c0D1F9E) | Decide a disputed result |
| Proposer | [`0xd0db…2957`](https://explorer.arc.io/address/0xd0db4880e4F01A1D6064B475c7D6cc64D4992957) | Propose a result after the close |
| Pauser | [`0x8786…2687`](https://explorer.arc.io/address/0x878655d9Aebaf655272ae9081A8B5cC742812687) | Stop new matches, lower limits |
| Operator | [`0x6c3D…C2F4`](https://explorer.arc.io/address/0x6c3DbD20407B6e777Baa3A6C31Eb7030B74eC2F4) | Submit matches of signed orders |

All of them belong to the Probex team. Probex is not a decentralized oracle, and [Who controls what](https://theprobex.xyz/docs/who-controls-what) says plainly what that means for you.

**Read the contract yourself**, with no key and no account:

```bash
npm ci
npm run example:exchange
```

## Technology

| Layer | Built with |
|---|---|
| Contract | Solidity 0.8.35, Foundry, OpenZeppelin |
| Matching engine | Rust, Axum, Alloy, Postgres |
| Application | Next.js 16, React 18, TypeScript, Tailwind CSS, wagmi, viem |
| Chain and money | Arc, native USDC |
| Forecasts | xAI Grok for research, and two model families for the agents |

```text
src/contracts/exchange/   The mainnet contract
mainnet/                  The matching engine and its rules, in Rust
src/app, src/components   The web application
src/lib/                  Markets, trading, forecasts and chain access
test/exchange/            Contract tests: unit, fuzz, invariant and fork
deployments/              Deployment records
docs/                     Architecture and operations
content/docs/             The public documentation
examples/                 Small scripts that read Probex from Arc
```

## Development

You need Node.js 24. The contract needs [Foundry](https://getfoundry.sh), and the engine needs [Rust](https://rustup.rs).

```bash
git clone --recurse-submodules https://github.com/syther069/Probex.git
cd Probex
npm ci
cp .env.example .env.local
npm run dev
```

[CONTRIBUTING.md](CONTRIBUTING.md) explains the setup, and [mainnet/README.md](mainnet/README.md) runs the contract, the engine and the app together on a private chain.

### Testing

| What | Command | Covers |
|---|---|---|
| Contract | `FOUNDRY_PROFILE=arc forge test` | Matching, settlement, roles and limits, with fuzz and invariant tests |
| Engine | `cargo test`, in `mainnet/` | Orders, matching, restarts, payouts, a database that fails and a node that refuses |
| Application | `npm test` | More than 3,400 tests of pages, trading, forecasts and documentation |

The documentation is tested too: a page that names a wrong address, fee or limit fails the build.

## Security

The contract has been reviewed internally and has **not had an external audit**. Please report a vulnerability in private: [SECURITY.md](SECURITY.md) says how.

If this website ever disappears, you can still [take out your funds from the contract](docs/mainnet/claim-from-the-contract.md).

## Roadmap

**Next**

- [ ] **Quoting engine:** keeps YES and NO orders open in the markets, run by the team with a fixed limit for losses
- [ ] **API for apps and AI agents:** read markets and place orders signed by your own wallet

**Later**

- [ ] **Price markets that settle by themselves,** from a price feed on Arc. Other markets keep a proposer and time to dispute
- [ ] **Markets with many answers,** not only YES or NO
- [ ] **External audit,** before any limit goes above 1,000 USDC
- [ ] **Higher limits,** step by step, after the audit

There are no dates, because we do not promise what we cannot keep. The [roadmap](https://theprobex.xyz/docs/roadmap) in the documentation is always the current one.

## Documentation

| For | Read |
|---|---|
| Traders | [First trade](https://theprobex.xyz/docs/first-trade), [Trading on Arc mainnet](https://theprobex.xyz/docs/arc-mainnet), [Rules](https://theprobex.xyz/docs/rules), [Questions](https://theprobex.xyz/docs/faq) |
| Builders | [Architecture](docs/architecture.md), [Matching engine](mainnet/README.md), [Examples](examples/README.md), [Contributing](CONTRIBUTING.md) |
| Operators | [Operations](docs/README.md) |
| Everyone | [Whitepaper](WHITEPAPER.md), [Terms](TERMS.md), [Privacy](PRIVACY.md) |

## License

Copyright © 2026–2027 the Probex contributors. All rights reserved. No open-source license is granted unless a license file is added.

---

<div align="center">
<sub>Probex is an independent project. It is not affiliated with or endorsed by Circle, Arc, xAI or X.<br>
AI forecasts can be wrong. Nothing here is financial advice.</sub>
</div>
