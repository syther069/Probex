# Probex on Arc mainnet, in Rust

Closed and not deployed. The contract is in [`src/contracts/exchange`](../src/contracts/exchange), in Solidity.

| Crate | What it does |
|---|---|
| `core` | The rules: orders, hashes, signatures, matching, rounding, fees. Whole numbers only, no network. Also builds for the browser |
| `server` | Accepts orders, matches them, sends matches and payouts to Arc, and reads the results back |

The server has no web address and no pages yet. It is a library: `place`, `cancel` and `work`. Orders are kept in memory; the
tables for a database are in `server/migrations`, never applied.

New markets start with a fee of 1%, `LAUNCH_FEE_BPS` in `core/src/lib.rs`. The newer order of a match pays it.

## Settings of the server

| Name | Value |
|---|---|
| `EXCHANGE_RPC_URL` | The Arc node |
| `EXCHANGE_ADDRESS` | The exchange contract |
| `EXCHANGE_OPERATOR_KEY` | The key that may send matches. Server only. It cannot take money or decide a result |

It does not start on Arc mainnet while `MAINNET_OPEN` in `server/src/config.rs` is `false`.

## Checks

```bash
cargo test
cargo clippy --all-targets -- -D warnings
cargo build -p probex-core --target wasm32-unknown-unknown
# With the real contract on a private chain. First: forge build, in the main folder.
EXCHANGE_OUT="$(cd .. && pwd)/out" cargo test -p probex-server --test anvil -- --ignored
```

The rules are the ones in [`test/exchange/examples.json`](../test/exchange/README.md). The contract is tested with the same file.

## Packages

| Package | Why |
|---|---|
| `alloy-primitives`, `alloy-sol-types` | Addresses, hashes, signature recovery, and the contract's types with their signing hashes |
| `alloy` | The same family for the server: talking to the Arc node and signing transactions |
| `tokio` | Waiting between two looks at the chain |
| `serde_json`, `k256` | Tests only: reading the examples, and signing them |

`Cargo.lock` fixes every version.
