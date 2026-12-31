# Keeping the trial private

How the trial stays closed to everybody but the owner. The server has the list and the secret; nothing of it is deployed.

## Why a list in the server is enough

Only the operator wallet can call `matchOrders`, and only our server has its key. So nobody can enter a bet without the server, whatever they do on Arc. What strangers can
do there needs no protection: finalize a result, start a payout (it goes to the holder) or dispute with a bond of their own.

There are three locks, and each one holds alone:

1. **The server takes orders only from listed wallets.**
2. **The contract never holds more than 50 USDC in bets**, 25 in one market. These limits are permanent: nobody can raise them, not even the admin Safe. The opening gets a contract of its own.
3. **The public website keeps mainnet closed.** The trial site runs on the owner's computer.

## 1. The list of wallets

`EXCHANGE_WALLETS`: addresses with commas between them, or the one word `everyone`.

- On Arc mainnet the server **does not start** without it, or when one part of it is wrong. No setting ever means "open" by being forgotten.
- An order of another wallet gets status 403, `not_invited`, before anything else is looked at. Nothing is stored.
- The list counts again when orders are matched. When a wallet is taken off, its waiting orders meet nobody and are not in the prices.
- Everything else stays open to every wallet: reading, cancelling, merging, payouts. Whoever is taken off the list keeps their tokens and gets paid.
- The log says how many may trade, and `GET /v1/health` has it as `tradingWallets` (`null` means everyone).

## 2. Only our site talks to the server

`EXCHANGE_SITE_SECRET`: at least 32 characters, the same in the website's server and here. Without it the server does not start on Arc mainnet.

- Every request must carry it in the header `Authorization: Bearer ...`, otherwise it gets status 401, `unauthorized`. There is no exception, `/v1/health` and `/v1/work` included.
- The production address on Vercel is open to the internet, so this is what keeps strangers out. It also keeps them from using up the free plan with real work, though not from sending requests: each
  refused one still counts as a request.
- A browser never gets the secret. Only the server of the website sends it.

## 3. The website

`theprobex.xyz` does not know the exchange. The trial site runs on the owner's computer, from the branch `mainnet-trial`, with the secret in its `.env.trial`. That branch switches off
its own previews on Vercel, see step 3 of the [runbook](exchange-runbook.md).

## Try it before any money is in

An order from a wallet that is not on the list is refused. The address of the server answers `unauthorized` in a browser. `theprobex.xyz` says that mainnet is not open.

## Later

The opening gets a second contract with a server setting, a database and limits of its own ([step 9 of the runbook](exchange-runbook.md#9-after-the-trial-the-exchange-of-the-opening-owner)). There `EXCHANGE_WALLETS` becomes `everyone` as the
very last step. The owner makes that change on Vercel and redeploys, and it is written in the log.
