# Probex on Arc mainnet: guide

**Status: closed.** The mainnet code is built and tested on private chains. The V3 contracts are not deployed on Arc
mainnet, they have not had an external audit, and `status` for mainnet is `prelaunch` in
[`src/lib/networks.ts`](../../src/lib/networks.ts). While it says that, the site offers no mainnet trade and the server
sends no mainnet transaction. Opening is a reviewed code change, not a setting.

| Read this | For |
|---|---|
| [launch-runbook.md](launch-runbook.md) | The owner: everything from new wallets to the first market, in order |
| [incident-runbook.md](incident-runbook.md) | The owner: a wrong result, a stolen key, a pause, an outage |
| [claim-from-the-contract.md](claim-from-the-contract.md) | Anyone: get your money out when the website is down |
| [Trading on Arc mainnet](../../content/docs/arc-mainnet.md) | Users: how a trade, a result and a claim work. Also on the site under `/docs/arc-mainnet` |

## Two networks, one site

| | Arc Testnet (5042002) | Arc mainnet (5042) |
|---|---|---|
| Open today | Yes | No |
| Money | Test USDC, no value | Real USDC |
| Contracts | V2.1, and the older Follow/Fade contract | V3 |
| Positions | YES and NO tokens | YES and NO tokens |
| Smallest and largest buy | 1 USDC, no upper limit | 1 to 100 USDC, and 500 USDC per wallet in 24 hours |
| Who creates markets | The owner, from the console | The owner, from the console, inside fixed limits |
| Who proposes a result | The owner, from the console | The owner, from the console |
| Who can dispute it | Anyone, with a bond | Anyone, with a bond |
| Who decides a dispute | The arbiter wallet | The arbiter Safe, at least 2 signatures |

Nothing runs on a schedule on either network. The owner settles markets by hand in the console.

## Listings: planned markets

A listing is a market that is not on Arc yet. It costs nothing until it is opened.

1. The owner writes or imports it in the console, under **Creation**. Its terms are fixed from then on.
2. The Markets page shows it as "Not open for trading yet", with its full terms and no price, pool or volume.
3. A visitor can ask for it with one free signature. The number is shown only in the console.
4. The owner picks a seed and opens it. The market gets exactly the listed terms, at the same address on the site. The console
   refuses when a term would differ, or when it closes in under 24 hours. One listing can never become two markets.

## How a V3 market works

1. The owner opens a listing, or approves a draft, in the console. After a 10 minute wait the market is created, with 0 or 10 to 100 USDC of
   seed.
2. A buy goes through the router: it turns USDC into equal YES and NO tokens and swaps the side you do not want.
   A sale does the reverse. Fees: 0.5% on the way in and 1% on the swap, with the settings in `.env.mainnet.example`.
3. Trading stops a set time before the market closes.
4. The owner requests the result and proposes it. Price markets need CoinGecko and Chainlink to agree. If they clearly
   disagree, the console only allows a cancel.
5. Anyone can dispute for 24 hours. The arbiter then decides.
6. The winning token pays 1 USDC. In a cancelled market every token pays 0.50 USDC.

## Where the rules live

| Rule | Enforced by |
|---|---|
| USDC per market and for the whole protocol, dispute window, bond, payout | The contracts: nobody can skip them |
| Raising a cap: 2 days' notice, never above the permanent maximum | The contracts |
| 1 USDC minimum, 100 per buy, 500 per day, terms, blocked countries | The site only. Someone who calls the contracts directly is not stopped by these |
| 5 markets and 300 USDC of seed per day, 2 markets per approval (a listing: 1) | The console |
| The terms of a listing never change, and one request per wallet | The mainnet database |

## Known limits

- The operator proposes results and one arbiter Safe decides disputes. This is not a decentralized oracle.
- Nobody is alerted when a result is proposed. See "Every day" in the launch runbook.
- Selling stops during a pause and when trading closes. Equal YES and NO can still be merged into USDC until the market
  is settled.
- The home page, leaderboard and share image still describe the build network, not the one picked in the switch.
- No bridge or "Get USDC" button in mainnet mode yet.
- Passkey accounts and one-tap claims for them are not built for mainnet.

## Where to look in the code

| Part | Files |
|---|---|
| Contracts and their tests | `src/contracts/v3`, `test/v3` |
| Deploy script | `script/DeployProbexV3.s.sol` |
| Network switch and status | `src/lib/networks.ts`, `src/lib/trade-network.ts`, `src/lib/market-scope.ts` |
| Trades, claims, limits | `src/lib/market-trade.ts`, `src/lib/trade-limits.ts`, `src/lib/router-trades.ts` |
| Creation limits | `src/lib/mainnet-launch.ts` |
| Listings | `src/lib/market-listings.ts`, `src/lib/listing-store.ts`, `src/lib/admin/listing-actions.ts` |
| Results | `src/lib/price-rule.ts`, `src/lib/v3-settlement.ts` |
| Console (owner only) | `src/lib/admin`, `src/app/probex-console-internal` |

Checks: `npx tsc --noEmit`, `npm test`, `npm run lint`, `npm run build`, `npm run check:bundles`, `forge test`.
