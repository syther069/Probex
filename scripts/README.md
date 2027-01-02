# Scripts

Run them from the repository root. Anything that writes to a database or sends a transaction only tries it out unless you ask for more, and needs the owner's OK on a live system.

## Trial of Arc mainnet

| Command | What it does |
|---|---|
| `npm run trial` | Starts the site with both networks on this computer, with the owner's console and a passkey. Needs the opening (the commit on the branch `trial-open`) and `.env.trial` (see `.env.trial.example`). `npm run trial -- --check` only looks whether everything is there |
| `scripts/trial/local-accounts.mjs` | Part of `npm run trial`: the small database on this computer for the owner's passkey |

## Checks

| Command | What it does |
|---|---|
| `npm run audit:baseline` | Fails when a dependency has a known problem that nobody has reviewed |
| `npm run check:settings -- --ask` | Checks the website's settings by name, never showing a value, and whether the exchange server, Arc and the databases answer. Every public build on Vercel does this first and stops when a setting is missing or wrong |
| `npm run check:bundles` | Fails when a page has grown past its size limit. Run it after a build |

## Database

| Command | What it does |
|---|---|
| `npm run db:setup -- --network testnet` | Tries out the tables for a new, empty database. See [db/README.md](../db/README.md) |
| `node scripts/apply-migration.mjs` | Applies one migration file to an existing database |
| `node scripts/migrate-signals.mjs` | The tables for AI forecasts, on an existing database. This one writes at once |
| `npx tsx scripts/backfill-market-chains.mts` | One-time repair of old market rows. Kept because migrations 010 and 011 refer to it |

## Forecasts

| Command | What it does |
|---|---|
| `npx tsx scripts/regenerate-event-forecast.mts` | Shows what making a forecast again would replace. With `--apply --yes` it does it, and that costs money at the AI provider |

## Contracts

| Command | What it does |
|---|---|
| `npm run contracts:build`, `npm run contracts:test` | Builds and tests the contracts with Foundry |
| `bash scripts/deploy/deploy-testnet-v2_1.sh` | Simulates the deployment of the development network |
| `powershell -ExecutionPolicy Bypass -File scripts/deploy/new-wallets.ps1` | Makes the four new wallets of the exchange as encrypted files on this computer. It asks for a password and shows only the addresses |
| `bash scripts/deploy/make-safes.sh <deploying wallet> <signer> <signer> <signer>` | Shows the two Safes of the exchange. With `--send` it makes them on Arc mainnet |
| `bash scripts/deploy/deploy-exchange.sh` | Simulates putting the exchange on Arc mainnet. Read [Deployment](../docs/mainnet/deployment.md) first |
| `bash scripts/deploy/exchange-host.sh <trading wallet>,<trading wallet>` | Shows how the exchange server is put on Vercel. With `--go` it asks for two things and does it |
| `node scripts/deploy/site-xai-key.mjs .env.local` | Gives the live site the xAI key of this computer as a secret, without showing it |
| `bash scripts/deploy/site-database.sh` | Tries the tables of the website's mainnet database. With `--go` it makes them and gives the address to the live site |
| `bash scripts/deploy/exchange-database.sh try` | Tries the tables of the exchange server on an empty database and takes them back |
| `bash scripts/ci/test-postgres.sh <empty folder>` | Starts a throwaway Postgres on this computer for the Rust tests. CI uses it too |
| `bash test/exchange-deploy/host.sh <empty folder>` | Tries that command against stand-ins for Vercel |
| `bash test/exchange-deploy/practice.sh private <empty folder>` | Practises the whole deployment on a private chain. `fork` uses a private copy of Arc mainnet |
| `bash scripts/deploy/deploy-v3.sh` | Simulates the version 3 deployment, which is not used. |
| `node scripts/export-v2_1-abis.mjs`, `node scripts/export-v3-abis.mjs` | Writes the contract interfaces to `src/lib` after a contract build |
| `npx tsx scripts/write-v2-manifest.mts` | Writes the record of the unused mainnet version 2 in `deployments/` |

`setup-empty-database.mjs` and `migration-target.mjs` are used by the commands above.
