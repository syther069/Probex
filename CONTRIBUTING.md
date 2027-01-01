# Contributing to Probex

Thank you for helping. Small, focused changes are the easiest to review. For anything large, please open an issue first.

There is no open-source license yet: see [License](README.md#license) before you reuse the code elsewhere.

## Set up

You need Node.js 24 and npm.

```bash
git clone --recurse-submodules https://github.com/syther069/Probex.git
cd Probex
npm ci
cp .env.example .env.local
npm run dev
```

Open [localhost:3000](http://localhost:3000).

**What works without any key or database:** the home page, the documentation, all tests, and the two [examples](examples/README.md) that read the live contract on Arc mainnet.

**What needs more:** the Markets page reads from a database and says that market data is unavailable until you connect one. [db/README.md](db/README.md) explains how. Forecasts, X Intents and passkey accounts each need their own key; [`.env.example`](.env.example) says which.

For the contracts, install [Foundry](https://getfoundry.sh).

## Check your change

CI runs the same commands on every pull request.

```bash
npm test                 # application tests
npm run typecheck        # types
npm run lint             # code style
npm run build            # production build
npm run check:bundles    # page size limits, after a build
npm run audit:baseline   # known problems in dependencies
FOUNDRY_PROFILE=arc forge test    # contract tests, if you touched src/contracts
cargo test                        # the matching engine, in mainnet/, if you touched it
```

## What we look for

- **A test that fails without your change.** For a bug, it should show the bug.
- **Plain words.** Probex is for people who have never traded. No jargon on a page, and no made-up numbers.
- **Docs that stay true.** If you change a fee, a time, a limit or an address, change `content/docs` too. A test compares them.
- **Nothing secret.** No keys, passwords, private addresses or real user data, also not in screenshots.

## Report something

- A bug or an idea: [open an issue](https://github.com/syther069/Probex/issues/new/choose).
- A wrong result: dispute it on the market page while the time is running. An issue does not stop the clock.
- A security problem: please do not open an issue. [SECURITY.md](SECURITY.md) says how to report it in private.
