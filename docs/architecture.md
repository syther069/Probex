# Architecture

Probex on Arc mainnet has three parts. Only one of them holds money.

```mermaid
flowchart TB
    U["Trader's wallet"] -->|"signs orders"| W["Web application<br>Next.js"]
    W -->|"signed orders"| E["Matching engine<br>Rust"]
    E <--> D[("Postgres<br>waiting orders, words of markets")]
    E -->|"matchOrders, payOut"| X["ProbexExchange<br>Solidity, Arc mainnet"]
    U -->|"approve, cancel, dispute, merge"| X
    X -->|"payouts in USDC"| U
    W -->|"reads"| X
    F["AI forecasts"] --> W
```

| Part | Code | Trusted with |
|---|---|---|
| Contract | `src/contracts/exchange` | The USDC of every match, and the final word on every rule |
| Matching engine | `mainnet/` | The list of waiting orders and the key that submits matches |
| Web application | `src/` | Showing the truth. It checks the engine's answers against the contract's hashes |

## The contract

`ProbexExchange` is one contract for all markets. It is not upgradeable.

**A market is a hash.** Its ID is the EIP-712 hash of the market's terms (category, question, rule, source, and what happens when the result is unclear), its times, the dispute bond and the fee. A change of one letter gives another market. The contract records a market at its first match, so creating one costs nothing on Arc.

**An order is a signature.** It names the wallet, the market, buy or sell, YES or NO, a price in whole cents, an amount, the highest accepted fee, an expiry and a salt. The contract checks the signature, for normal and for smart contract wallets.

**Three ways to match**

| Newer order | Waiting order | What happens |
|---|---|---|
| Buy YES | Buy NO | Both pay, together 1 USDC a pair, and a new YES and NO are created |
| Buy | Sell of the same token | The token changes hands for the price |
| Sell YES | Sell NO | The pair is given up, and its 1 USDC is split between the two |

Every YES and NO in existence is backed by 1 USDC in the contract. The invariant tests check this after every random step.

**Settlement**

```mermaid
flowchart TB
    O["Open"] -->|"proposer"| P["Proposed"]
    P -->|"no dispute"| F["Final"]
    P -->|"bond"| D["Disputed"]
    D -->|"arbiter"| F
```

| Step | Who | When |
|---|---|---|
| Open to proposed | The proposer | After the close |
| Proposed to final | Anyone | When nobody disputed in time |
| Proposed to disputed | Anyone, with a bond | During the dispute window |
| Disputed to final | The arbiter | After the dispute window |
| Open or disputed to cancelled | Anyone | After the cancel time, when there is no decision |

A dispute window is 1 to 7 days and a bond 25 to 500 USDC, both fixed in the market's ID. The arbiter cannot decide before the dispute window ends. When a market passes its cancel time without a result, anyone can cancel it, and every token pays 0.50 USDC.

**What the roles can and cannot do.** No role can withdraw the USDC of a match, change a market's terms or trade for somebody. The weak point is the result: a dishonest arbiter could decide a disputed market wrongly, and a wrong proposal that nobody disputes becomes final. That is why the two are separate wallets, the arbiter needs 2 of 3 signatures and cannot act before the dispute window ends, and a newly named arbiter has to wait 2 days. A pause stops new matches and nothing else: results, payouts, merging pairs and cancelling orders go on.

## The matching engine

Two Rust crates in `mainnet/`:

- **`core`** holds the rules: hashes, prices, rounding, fees and matching. It uses whole numbers only and has no network access. The contract's tests and the engine share the same worked examples.
- **`server`** takes orders, matches them by price and then by time, sends transactions and reads the chain back.

| Property | How |
|---|---|
| No lost transaction | Each one is written to the database before it is sent, with a fixed number (nonce), so a restart continues it and never repeats it |
| No double spending | A wallet's waiting orders count together against its balance and permission |
| The chain is the truth | Fills, positions and volume come from the contract. A number that cannot be confirmed is shown as unknown, never as zero |
| Several servers | The database lets one server send at a time |
| No scheduled jobs | Work is finished inside requests. When nobody visits, nothing is left half done |

[mainnet/README.md](../mainnet/README.md) has the API and a full local setup.

## The web application

Next.js serves the pages and passes requests to the engine. It works out every market's hash again from the words it shows, so what you read is what you sign. Limits and balances are read from Arc.

## AI forecasts

One research step collects dated evidence from the web and X. Several agents then read the same evidence, each with its own way of thinking, and give a chance of YES with reasons. They never see the market price. The published number is the middle of their answers. A forecast is information only: it never sets a price or decides a result.

## If something fails

| Down | What still works |
|---|---|
| Website | Everything on Arc |
| Engine or database | Results, payouts, disputes, merging and cancelling, directly on the contract. No new matches |
| The whole team | The same. A market without a result can be cancelled by anyone after its cancel time |

[Take out your funds without the website](mainnet/claim-from-the-contract.md) has the commands.
