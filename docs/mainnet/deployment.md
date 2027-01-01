# Deployment

How the contract and the matching engine go online. Every script shows what it would do first and changes nothing without `--send` or `--go`. No script takes a private key or a password as an argument, in a setting or in a file.

## 1. Wallets

| Role | Kind | Used for |
|---|---|---|
| Admin and treasury | Safe, 2 of 3 | Roles, raising limits, fees |
| Arbiter | Safe, 2 of 3 | Disputed results |
| Proposer, pauser, operator | One wallet each | One task each |
| Deploying wallet | Separate | One transaction. It has no power afterwards |

The deployment script refuses a wallet with two roles, a Safe that needs fewer than two signatures, and any wallet on the blocked list. Keys are made and kept in encrypted keystores (`scripts/deploy/new-wallets.ps1`), and the Safes by `scripts/deploy/make-safes.sh`.

## 2. The contract

Copy `mainnet/deploy/exchange.env.example` to `.env.exchange` and fill in addresses and limits.

```bash
bash scripts/deploy/deploy-exchange.sh             # shows roles, limits, cost and the address
bash scripts/deploy/deploy-exchange.sh --send      # asks once, then sends one transaction
bash scripts/deploy/deploy-exchange.sh --check     # reads it back from Arc and compares everything
```

The script builds from a clean copy of a reviewed commit, stops when the contract differs from that commit, and writes a record to `deployments/` only after the contract was read back. It refuses to open a second exchange while an earlier one is not paused.

Rehearse it first on a private copy of Arc:

```bash
bash test/exchange-deploy/practice.sh fork <an empty folder>
```

## 3. The engine and its database

`scripts/deploy/exchange-host.sh` puts the container in `mainnet/` on its host and makes the tables from `mainnet/server/migrations`. The settings of the server are in [mainnet/README.md](../../mainnet/README.md#settings-of-the-server).

- One database belongs to one exchange. The server refuses a database of another one.
- The engine answers only requests that carry the secret it shares with the website.
- The operator key must never be used by two running deployments for different exchanges.

## 4. The website

The address of the exchange is a reviewed line of code, `MAINNET_EXCHANGE` in `src/lib/networks.ts`. It is never a setting and never an answer of the engine. Tests compare it, the limits and the documentation with the deployment record.

## 5. Before people trade

1. `--check` passes.
2. The engine's `GET /v1/health` names the same exchange and a fresh history.
3. Pause and resume once, from the pauser wallet.
4. Make one small trade between two wallets, and compare the fee, the positions and `owed()` with the contract.
