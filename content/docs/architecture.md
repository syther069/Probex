:::visual architecture
:::

## The main rule

**Arc is the truth. Everything else is a helper.** If the website or the database disappeared, the markets, your shares and your USDC would still be on Arc, and you could still claim.

## The parts

:::table
Part | What it does | If it fails
Contracts on Arc | Hold USDC, issue shares, set prices, record results, pay winners | Nothing else can replace them
Website (Next.js) | Shows markets and prepares transactions for you to confirm | Use the contracts directly
Database (Neon Postgres) | A fast copy of the markets and trades, plus forecasts and profiles | Pages get slower or show less
Circle services | Passkey accounts and moving USDC to Arc | Use a normal wallet, or USDC already on Arc
xAI Grok | Drafts questions and makes forecasts | No new drafts or forecasts. Trading goes on
CoinGecko | The closing price of price markets | A person checks the result
:::

## What happens when you buy

:::steps
The page asks Arc for the price | It reads the pool, not our database.
You see the preview | Shares, average price, fees and the least you will get.
You confirm | Your account sends the trade to the router contract.
The router does it in one transaction | It pays the market, swaps in the pool and sends you the shares. If anything fails, nothing happens.
The site shows your trade | It appears at once, and the copy in the database is checked against Arc.
:::

## What we built it with

:::table
Layer | Tools
Contracts | Solidity 0.8.35, Foundry, OpenZeppelin
App | Next.js 16, React 18, TypeScript, Tailwind CSS
Wallets and chain | viem, wagmi, WalletConnect, Circle Modular Wallets, Circle Bridge Kit
Data | Neon Postgres
AI | xAI Grok, with web search and X search
:::

The code is on [GitHub](https://github.com/syther069/Probex), with more than 3,000 application tests and 280 contract tests.
