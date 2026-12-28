# Probex on Arc mainnet, in Rust

Closed and not deployed. The contract is in [`src/contracts/exchange`](../src/contracts/exchange), in Solidity.

| Crate | What it does |
|---|---|
| `core` | The rules: orders, hashes, signatures, matching, rounding, fees. Whole numbers only, no network. Also builds for the browser |
| `server` | Accepts orders, matches them, sends matches and payouts to Arc, and reads the results back |

The pages are the ones of the website (`src/`), which asks this server over JSON. Orders are kept in memory, so they are gone
after a restart; the tables for a database are in `server/migrations`, never applied.

## Try it on this computer

```bash
FOUNDRY_PROFILE=arc forge build               # in the main folder, once
cd mainnet
EXCHANGE_OUT="$(cd .. && pwd)/out" cargo run -p probex-server --example local
```

That starts a private chain (127.0.0.1:8545, number 31337) with the real contract, test USDC, and the markets of
`local/sample.json` with orders signed by anvil's public test keys. The API is at `http://127.0.0.1:8797/v1/markets`. For the
pages, start the website with `EXCHANGE_LOCAL_URL=http://127.0.0.1:8797` (see `.env.example`) and switch it to mainnet.

## The JSON

Amounts are text with whole units (1 USDC is `"1000000"`), prices whole cents, times seconds. An error is `{"error": "code"}`.

| Request | Answer |
|---|---|
| `GET /v1/rules` | Chain, exchange, USDC, step, fee and limits: what a page needs to build an order |
| `GET /v1/markets`, `/v1/markets/{id}` | The words and the text that was hashed, times, state, result, waiting orders per price, last match, volume |
| `GET /v1/wallets/{wallet}/orders` | Open orders of a wallet |
| `GET /v1/wallets/{wallet}/markets/{id}` | One wallet in one market: USDC, permission, tokens, orders |
| `POST /v1/orders`, `GET /v1/orders/{hash}` | Place a signed order, and what became of it |
| `POST /v1/orders/{hash}/cancel` | Cancel, with a signature of the same wallet |

An order is `waiting`, `matched` (written down, not sent), `sent` (on its way to Arc), `done` or `closed`. `filled` is only what
Arc has confirmed. Reading is public. There is no request that adds a market: they come from the file in `EXCHANGE_MARKETS`.

New markets start with a fee of 1%, `LAUNCH_FEE_BPS` in `core/src/lib.rs`. The newer order of a match pays it.

## Settings of the server

| Name | Value |
|---|---|
| `EXCHANGE_RPC_URL` | The Arc node |
| `EXCHANGE_ADDRESS` | The exchange contract |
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
