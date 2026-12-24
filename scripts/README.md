# Project scripts

Run commands from the repository root.

## Supported commands

| Command | Purpose |
| --- | --- |
| `npm run generate` | Invoke the authenticated market-generation route locally |
| `npm run resolve` | Invoke the authenticated market-resolution route locally |
| `npm run db:migrate` | Apply the development database schema |
| `node scripts/setup-empty-database.mjs --network mainnet` | Try, then with `--apply --yes` make, all tables in a new, empty database. Refuses one that already has tables |
| `npm run check:bundles` | Enforce frontend bundle budgets |
| `npm run audit:baseline` | Enforce the production dependency-audit ceiling |
| `npm run ops:check-markets` | Read current and historical ARC market counts |
| `npm run ops:check-owner` | Read the deployed ArcSignal contract owner |
| `npm run ops:check-v2` | Verify V2 bytecode, dependencies, USDC, version, and role assignments |
| `npm run contracts:build` | Compile contracts and enforce deployable bytecode-size limits |
| `npm run contracts:test` | Run legacy and V2 Foundry unit/fuzz tests |
| `npm run ops:scheduler` | Run one external-data scheduler diagnostic |

## Deployment utilities

`deploy/legacy/` contains manual contract deployment helpers retained for recovery.
They are not part of CI or normal application deployment. Build Foundry artifacts
before using the Foundry helper, and provide deployment credentials through the
environment rather than source files or command arguments.

The currently deployed contract is the source of truth. Never replace it merely
because these historical helpers exist.
