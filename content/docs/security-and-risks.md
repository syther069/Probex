:::security Read this before you trade
The contracts have **not had an external audit**, on testnet and on mainnet. On Arc mainnet you use real USDC, and you can lose all of it. Only use what you can afford to lose.
:::

## What could go wrong

:::table
Risk | What it means | What we do about it
A bug in a contract | Funds could be lost or locked | Automatic tests, an internal review and limits. On mainnet one contract holds all bets, 250 USDC at most for now. On testnet each market has its own
A wrong result | If nobody disputes it in time, it becomes final | Named sources, exact rules, a fixed time to dispute
Too much trust in our team | We propose results and decide disputes | We say so, and every step is public on Arc
A small market | You may sell at a bad price. On mainnet there may be no buyer at all | The preview shows the price before you confirm
A wrong AI forecast | It can be wrong, old or badly sourced | Sources and past misses are public
A fake crowd on X | The X number can be pushed | Signs of copies are marked, small samples are not shown
A service is down | The site, Arc or Circle may not answer | What the contract owes you stays yours, and can be paid out without our site
A lost passkey | We cannot restore the account | Use a passkey that syncs or has a backup
:::

## What protects you

- **Your keys stay with you.** We cannot move your USDC or shares.
- **Every share is covered.** For each pair of YES and NO, the contract holds 1 USDC.
- **Terms are fixed.** Nobody can change a question, rule or fee after a market opens.
- **A pause cannot trap you.** It stops new trades, not claims or payouts.
- **Limits.** On mainnet a market can hold at most 25 USDC, and all markets together 50 USDC. On testnet a market can hold at most 10,000 USDC.

## Stay safe

- Use only `https://theprobex.xyz`.
- We never ask for a seed phrase, a private key or a passkey code.
- Never send real USDC to a Probex passkey account. It works on testnet only.

## Report a problem

Found a weakness? Please report it in private first. [SECURITY.md](https://github.com/syther069/Probex/blob/main/SECURITY.md) says how.
