# Probex

Probex was previously called ArcSignal. The repository and some internal names keep the old name.

USDC prediction markets on Arc Testnet. Traders take a **Follow** or **Fade**
position, and resolved pools settle pari-mutually on-chain.

- Production: [arc-signal.xyz](https://arc-signal.xyz)
- Network: Arc Testnet (`5042002`); native currency is USDC
- Probex contract: `0x4f33115a18fe6a181be98610ddde3fab71efabed`
- Testnet USDC: `0x3600000000000000000000000000000000000000`

> Testnet software. The contracts are unaudited and must not be used with
> real-value funds.

## Two networks

| | Arc Testnet (`5042002`) | Arc mainnet (`5042`) |
|---|---|---|
| Status | Open, test USDC | Built and tested, **not open**. No external audit yet, contracts not deployed |
| Contracts | V2.1 YES/NO markets, and the older Follow/Fade contract | V3 YES/NO markets |
| Buy | From 1 USDC | 1 to 100 USDC, 500 USDC per wallet in 24 hours |

One site serves both. Mainnet stays in `prelaunch` in `src/lib/networks.ts` until the launch gates are met, and opening
it is a reviewed code change. Start with the [mainnet guide](docs/mainnet/README.md).

## Admin console (owner only)

The owner creates markets, proposes results and pauses trading in a private console. It is off unless its settings are
present, it needs a registered passkey, and every action asks for that passkey again and is written to a log. Its address
is not published. Nothing runs on a schedule: the owner settles markets by hand.

![Probex dashboard](public/screenshots/dashboard.png)

## Documentation

- [Protocol and application guide](DOCS.md)
- [Whitepaper](WHITEPAPER.md)
- [Privacy policy](PRIVACY.md)
- [Terms](TERMS.md)
- [Operations and maintenance scripts](scripts/README.md)
- Mainnet: [guide](docs/mainnet/README.md), [launch runbook](docs/mainnet/launch-runbook.md),
  [incident runbook](docs/mainnet/incident-runbook.md), [claim without the website](docs/mainnet/claim-from-the-contract.md)

## Current capabilities

- AI-generated crypto and football market theses
- On-chain Follow/Fade staking with USDC
- Pool-derived payout estimates with no deployed-contract trading fee
- On-chain user profiles and transaction verification
- Indexed Neon data with a bounded 60-market Arc Multicall fallback
- Authenticated generation, resolution, maintenance, and indexing routes
- Responsive market, portfolio, leaderboard, feed, and analytics interfaces

Market generation and resolution are currently owner-controlled testnet
operations. Decentralized resolution is a roadmap item. Arc mainnet support is
built but not open.

## Repository layout

```text
.
├── .github/workflows/       # CI (nothing runs on a schedule)
├── db/schema.sql            # PostgreSQL/Neon schema
├── lib/                     # Foundry dependencies
├── public/                  # Runtime images and screenshots
├── scripts/
│   ├── diagnostics/         # Read-only ARC diagnostics
│   ├── operations/          # Operational checks
│   ├── deploy/legacy/       # Manual recovery deployment helpers
│   └── README.md            # Script usage and safety notes
├── src/
│   ├── app/                 # Next.js pages and API routes
│   ├── components/          # Shared React components
│   ├── contracts/           # Probex Solidity source
│   ├── hooks/               # Client hooks
│   ├── lib/                 # Chain, data, and domain logic
│   └── __tests__/           # Vitest regression tests
└── test/                    # Foundry contract tests
```

Generated directories such as `.next/`, `out/`, caches, logs, and
`node_modules/` are intentionally excluded from Git.

## Local development

Requirements:

- Node.js 20 or newer
- npm
- Foundry when running Solidity tests

```bash
git clone https://github.com/syther069/ArcSignal-.git
cd ArcSignal-
npm install
cp .env.example .env.local
npm run dev
```

Configure only the variables required for the flow you are running. Never
commit private keys, tokens, wallet files, or populated environment files.

## Verification

```bash
npx tsc --noEmit
npm test
npm run lint
npm run build
npm run check:bundles
npm run audit:baseline
forge test
```

The production dependency audit uses a checked baseline so new vulnerabilities
fail CI without misrepresenting existing advisories as resolved.

## Data and transaction integrity

- Arc RPC receipts and matching Probex events are authoritative for
  transaction finality. Arc has deterministic finality; one confirmation is
  normally enough.
- The indexer defaults to `INDEX_CONFIRMATIONS=1` (one block behind the latest
  observed head). Operators may raise this for RPC lag or conservative policy.
- External testnet explorers are not treated as proof.
- Neon is a fast read model, not the source of truth.
- When Neon is unavailable, public reads use bounded ARC snapshots rather than
  unbounded log scans or per-market RPC storms.
- Empty, incomplete, and unavailable data states are reported explicitly; the
  application does not fabricate positions, history, rankings, or receipts.

## License and ownership

Copyright belongs to the Probex project contributors. No open-source license
is granted unless a license file is added explicitly.