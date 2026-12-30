# Exchange tests

`examples.json` holds the matching, rounding and signature rules as examples, so that every language can test against the same
numbers. `make-examples.mjs` writes it with its own small matcher and viem; the contract had no part in it.

| Part | Meaning |
|---|---|
| `domain`, `typeHashes`, `market` | What orders are signed for: the EIP-712 domain, the hashes of the two types, one market and its id |
| `keys`, `wallets` | Four test wallets. Orders name them by number |
| `terms` | The words of a market, the text made of them, and its hash, which is the `termsHash` of a market |
| `cases[].feeBps`, `cases[].marketId` | The fee of this example and its market: `market` with that fee. 50 is 0.5%, 100 is 1%, the launch fee |
| `cases[].limit` | The most USDC that may be locked in this market |
| `cases[].startUsdc` | USDC of each wallet at the start |
| `cases[].orders[]` | Every order in the order it arrives. `hash` is its EIP-712 struct hash, `digest` what the wallet signs |
| `cases[].steps[]` | One per order: `fills` lists the waiting orders it meets, in turn, with the amount, the waiting order's price, what each side pays or gets, and the fee of the newer order |
| `cases[].end` | USDC, YES and NO per wallet, the open pairs and the fees |

All amounts are whole units: 1 USDC and 1 token are 1,000,000. Prices are cents.

**The rules.** Best price for the newer order first, then the oldest. The waiting order sets the price. What is left waits. A wallet
never meets itself. A new pair fills up to the room under the limit, in steps of 0.01 token; the rest of the order goes on waiting. The fee is `ceil(USDC of the newer order x feeBps / 10,000)` per fill.
At 1% nothing is rounded, because orders come in steps of 0.01 token.

Costs on Arc: see the top of `measure-gas.mjs`.

`ExchangeLedger.t.sol` keeps a second bookkeeping from the events alone and compares it after every step. `ExchangeArcNode.t.sol`
runs the contract inside Arc's own node, with the real USDC and precompiles, as a read-only call (needs `ARC_MAINNET_RPC_URL`).
`ExchangeWaiting.t.sol` has the two waiting times: no ruling before the dispute window is over, and 2 days for a new arbiter.
