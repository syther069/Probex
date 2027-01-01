<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Working on Probex

For people and coding agents. [README.md](README.md) says what Probex is, [CONTRIBUTING.md](CONTRIBUTING.md) how to set it up and check a change.

## Where things are

- `src/app` pages and API routes, `src/components` interface, `src/lib` everything else: markets, trading, forecasts, settlement.
- `src/contracts/exchange` is the live contract on Arc mainnet and `mainnet/` its matching engine, in Rust. `docs/architecture.md` explains both.
- `deployments/arc-5042-exchange-opening.json` has the live address, roles and limits. The other contracts in `src/contracts` are earlier versions or run on the development network.
- `content/docs` is the public documentation, and `src/__tests__/docs-site.test.tsx` compares it with the code.
- Probex was called ArcSignal. Contract names, some variables and some environment names keep the old name on purpose.

## Rules

1. Never print, paste or commit a private key, a password or a filled-in environment file.
2. Never use the wallets in `COMPROMISED_WALLETS` in `src/lib/status-labels.ts`.
3. Ask the owner before a mainnet transaction, a change to production settings, a database migration or a push to `main`.
4. Never change a file in `public/oracle-rules-*.json`. Its hash is stored on-chain, so a new rule needs a new file.
5. Arc uses USDC for network fees: 18 decimals as the native balance, 6 decimals as a token. It is one balance, not two.
6. Never show made-up numbers. When something cannot be read, say so on the page.
7. Write the failing test first. Before you finish, run the checks in CONTRIBUTING.md.
8. New features that write, spend or publish are off by default, behind a setting in `.env.example`.
