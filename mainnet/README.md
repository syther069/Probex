# Probex on Arc mainnet, in Rust

Closed and not deployed. The contract is in [`src/contracts/exchange`](../src/contracts/exchange), in Solidity.

| Crate | What it does |
|---|---|
| `core` | The rules: orders, hashes, signatures, matching, rounding, fees. Whole numbers only, no network. Also builds for the browser |
| `server` | Accepts orders, matches them, sends matches and payouts to Arc, and reads the results and the history back |

The pages are the ones of the website (`src/`), which asks this server over JSON. Orders are kept in memory, so they are gone
after a restart; the tables for a database are in `server/migrations`, never applied.

Trades, volume, payouts and what a wallet paid come from the events of the contract, so a restart loses none of it. The server
reads them from the first block of the exchange, in ranges the node accepts, and then goes on whenever a page or a match needs
it. A number is given only when everything was read and the events add up to what the contract holds. Until then the answer says
that it is not known. Orders never wait for this.

## Try it on this computer

```bash
FOUNDRY_PROFILE=arc forge build               # in the main folder, once
cd mainnet
EXCHANGE_OUT="$(cd .. && pwd)/out" cargo run -p probex-server --example local
```

That starts a private chain (127.0.0.1:8545, number 31337) with the real contract, test USDC, and the markets of
`local/sample.json` with orders signed by anvil's public test keys. The API is at `http://127.0.0.1:8797/v1/markets`. For the
pages, start the website with `EXCHANGE_LOCAL_URL=http://127.0.0.1:8797` (see `.env.example`) and switch it to mainnet.

To try a restart of the server alone, start the chain yourself first, in another window, with `anvil --chain-id 31337`. The
example then uses it and leaves it running, and the next start finds the same exchange and markets there. With `-- empty` after
the command a fresh chain gets an exchange without markets and orders.

## The JSON

Amounts are text with whole units (1 USDC is `"1000000"`), prices whole cents, times seconds. An error is `{"error": "code"}`.

| Request | Answer |
|---|---|
| `GET /v1/rules` | Chain, exchange, USDC, step, fee and limits: what a page needs to build an order |
| `GET /v1/markets`, `/v1/markets/{id}` | The words and the text that was hashed, times, state, result, waiting orders per price, last match, volume |
| `GET /v1/markets/{id}/traders` | Every wallet that had a match in this market. Who still gets something, Arc says |
| `GET /v1/health` | For the owner's console: chain, exchange, the operator wallet, and how many seconds ago every event was read (null: never). It answers while Arc does not |
| `GET /v1/analytics` | The numbers of the Analytics page: the markets, what was traded in all and per day, the USDC of the contract against what it owes, and when each result was proposed, disputed and final. `trading` and `settlements` are null while a part is not known |
| `GET /v1/wallets/{wallet}/orders` | Open orders of a wallet |
| `GET /v1/wallets/{wallet}/portfolio` | Everything about a wallet: USDC, open orders, and for each market it traded in or has an order in: the tokens now, what it paid and got, the fees, and each trade, merge and payout. `complete` is false while a part is not known; `history` is then null for the markets concerned |
| `GET /v1/wallets/{wallet}/markets/{id}` | One wallet in one market: USDC, permission, tokens, orders |
| `POST /v1/orders`, `GET /v1/orders/{hash}` | Place a signed order, and what became of it |
| `POST /v1/orders/{hash}/cancel` | Cancel, with a signature of the same wallet |

An order is `waiting`, `matched` (written down, not sent), `sent` (on its way to Arc), `done` or `closed`. `filled` is only what
Arc has confirmed. An order that was cancelled on Arc (`cancelOrder`, `cancelAllOrders`) leaves the list without asking this
server. Reading is public. There is no request that adds a market: they come from the file in `EXCHANGE_MARKETS`.

New markets start with a fee of 1%, `LAUNCH_FEE_BPS` in `core/src/lib.rs`. The newer order of a match pays it.

## Settings of the server

| Name | Value |
|---|---|
| `EXCHANGE_RPC_URL` | The Arc node |
| `EXCHANGE_ADDRESS` | The exchange contract |
| `EXCHANGE_FIRST_BLOCK` | The block the exchange was made in. The server checks it and does not start with another one |
| `EXCHANGE_OPERATOR_KEY` | The key that may send matches. Server only. It cannot take money or decide a result |
| `EXCHANGE_MARKETS` | A file with the markets, see `server/src/seed.rs` |
| `EXCHANGE_LISTEN` | Where it listens, `127.0.0.1:8797` if not set |

It does not start on Arc mainnet while `MAINNET_OPEN` in `server/src/config.rs` is `false`.

## Checks

```bash
cargo test
cargo clippy --all-targets -- -D warnings
cargo build -p probex-core --target wasm32-unknown-unknown
# With the real contract on a private chain. First: FOUNDRY_PROFILE=arc forge build, in the main folder.
EXCHANGE_OUT="$(cd .. && pwd)/out" cargo test -p probex-server --test anvil -- --ignored
```

The rules are the ones in [`test/exchange/examples.json`](../test/exchange/README.md). The contract is tested with the same file.

## Packages

| Package | Why |
|---|---|
| `alloy-primitives`, `alloy-sol-types` | Addresses, hashes, signature recovery, and the contract's types with their signing hashes |
| `alloy` | The same family for the server: talking to the Arc node and signing transactions |
| `axum`, `tokio` | The web address, and waiting between two looks at the chain |
| `serde`, `serde_json` | Reading and writing JSON |
| `k256` | Tests only: signing the examples |

`Cargo.lock` fixes every version.
