:::security Read this before you trade
The contracts have **not had an external audit**. Probex runs on a test network with money that has no value. Do not treat it as ready for real money.
:::

## What could go wrong

:::table
Risk | What it means | What we do about it
A bug in a contract | Funds in a market could be lost or locked | Automatic tests, limits for each market, separate contracts for each market
A wrong result | If nobody disputes it in time, it becomes final | Named sources, exact rules, a fixed time to dispute
Too much trust in our team | We propose results and decide disputes | We say so, and every step is public on Arc
A small market | You may sell at a bad price | The preview shows the real average price first
A wrong AI forecast | It can be wrong, old or badly sourced | Sources and past misses are public
A fake crowd on X | The X number can be pushed | Signs of copies are marked, small samples are not shown
A service is down | The site, Arc or Circle may not answer | Claims never expire, and work without our site
A lost passkey | We cannot restore the account | Use a passkey that syncs or has a backup
:::

## What protects you

- **Your keys stay with you.** We cannot move your USDC or shares.
- **Every share is covered.** For each pair of YES and NO, the market contract holds 1 USDC.
- **Terms are fixed.** Nobody can change a question, rule or fee after a market opens.
- **A pause cannot trap you.** It stops new trades, not claims.
- **Limits.** A market on testnet can hold at most 10,000 USDC.

## Stay safe

- Use only `https://arc-signal.xyz`.
- We never ask for a seed phrase, a private key or a passkey code.
- Never send real USDC to a testnet address.

## Report a problem

Found a weakness? Please report it in private first. [SECURITY.md](https://github.com/syther069/Probex/blob/main/SECURITY.md) says how.
