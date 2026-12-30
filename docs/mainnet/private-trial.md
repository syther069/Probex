# Keeping the trial private

**Not built yet.** This is the design for the server in `mainnet/server`.

## Why a list in the server is enough

Only the operator wallet can call `matchOrders`, and only our server has its key. So nobody can enter a bet without the server, whatever they do on Arc. What strangers can
do there needs no protection: finalize a result, start a payout (it goes to the holder) or dispute with a bond of their own.

There are three locks, and each one holds alone:

1. **The server takes orders only from listed wallets.** This is the new part.
2. **The contract holds at most 50 USDC** during the trial, 25 in one market. It is set at the deployment, and raising it takes 2 signatures and 2 days.
3. **The public website keeps mainnet closed.** The trial site runs on the owner's computer.

## 1. The list of wallets

`EXCHANGE_WALLETS`: addresses separated by commas, or the one word `everyone`.

- On Arc mainnet the server **does not start** when it is missing, empty, or has one part that is not an address. No setting ever means "open" by being forgotten. On
  the private chain of a developer, missing means everyone.
- `everyone` together with addresses is a mistake, and the server does not start.
- `POST /v1/orders` with another wallet: status 403, code `not_invited`. It is checked first, before the signature is looked at and before anything is
  stored or asked from Arc.
- It is checked **again when orders are matched**, for both sides. An order that was stored before the list became shorter must not match. It is left out of the
  match, not closed.
- Everything else stays open to every wallet: cancelling, reading, payouts, merging. A person who is taken off the list keeps their tokens and gets paid.
- The first line of the log says `3 wallets may trade` or `Everyone may trade`. `GET /v1/health` gives the number (`null` for everyone), so the owner's console can
  show it.

## 2. Only our site talks to the server

`EXCHANGE_SITE_SECRET`: at least 32 characters, the same in the website's server and here.

- On Arc mainnet the server does not start without it. Every request must carry it in the header `Authorization: Bearer ...`; otherwise status 401, code `unauthorized`. No
  exception, `/v1/health` included: the host only looks whether the port is open.
- Compare it without stopping at the first wrong character. Never write it to a log.
- The reason: behind a host every caller has the same address, so the limits per address count strangers and our site together. A stranger could use up all 300 writes a
  minute, and nobody could trade or cancel.
- The website adds the header in `askExchange` (`src/lib/exchange/server.ts`), on its server only. That function reaches only this computer today; for the trial it needs a second
  setting that takes `https` addresses.

## Tests that must fail without it

A wallet not on the list (nothing stored) · a listed wallet with other upper and lower case · an order stored, then the wallet taken off, then a matching order: no match · cancel
by a wallet that is not on the list · mainnet without the setting, with `everyone,0x...`, with a broken address: no start · no header, a wrong one, a right one · no secret in any answer or log.

## Later

For the opening the setting becomes `everyone`. That is a change on the host which the owner makes, and it is written in the log.
