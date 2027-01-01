# Probex matching engine

The Rust server behind the live markets on Arc mainnet. It works with one contract, [`ProbexExchange`](../src/contracts/exchange), and [Architecture](../docs/architecture.md) shows how the two fit together.

| Crate | What it does |
|---|---|
| `core` | The rules: orders, hashes, signatures, matching, rounding, fees. Whole numbers only, no network. Also builds for the browser |
| `server` | Accepts orders, matches them, sends matches and payouts to Arc, and reads the results and the history back |

The pages are the ones of the website (`src/`), which asks this server over JSON.

Markets, orders, the history and the note about the transaction under way are kept in Postgres when `EXCHANGE_DATABASE_URL` is
set, so a restart loses nothing: the next server goes on where the last one stopped, at the latest 30 seconds later. Without the
setting they are in memory only and gone at the end, and the server says so. On Arc mainnet it does not run like that.

Trades, volume, payouts and what a wallet paid come from the events of the contract, so a restart loses none of it. The server
reads them from the first block of the exchange, in ranges the node accepts and with 0.7 seconds between them, because Arc's node
refuses many questions in a row. Then it goes on whenever a page or a match needs it. A number is given only when everything was read and the events add up to what the contract holds. Until then the answer says
that it is not known. Orders never wait for this.

## Try it on this computer

```bash
FOUNDRY_PROFILE=arc forge build               # in the main folder, once
cd mainnet
EXCHANGE_OUT="$(cd .. && pwd)/out" cargo run -p probex-server --example local
```

That starts a private chain (127.0.0.1:8545, number 31337) with the real contract, test USDC, and the markets of
`local/sample.json` with orders signed by anvil's public test keys. The API is at `http://127.0.0.1:8797/v1/markets`. For the
pages, start the website with `EXCHANGE_LOCAL_URL=http://127.0.0.1:8797` (see `.env.example`) and switch it to mainnet.

To try a restart of the server alone, start the chain yourself first, in another window, with `anvil --chain-id 31337`. The
example then uses it and leaves it running, and the next start finds the same exchange and markets there. With `-- empty` after
the command a fresh chain gets an exchange without markets and orders.

## The JSON

Amounts are text with whole units (1 USDC is `"1000000"`), prices whole cents, times seconds. An error is `{"error": "code"}`.

| Request | Answer |
|---|---|
| `GET /v1/rules` | Chain, exchange, USDC, step, fee and limits: what a page needs to build an order |
| `GET /v1/markets`, `/v1/markets/{id}` | The words and the text that was hashed, times, state, result, waiting orders per price, last match, volume |
| `GET /v1/markets/{id}/traders` | Every wallet that had a match in this market. Who still gets something, Arc says |
| `GET /v1/health` | For the owner's console: chain, exchange, the operator wallet, and how many seconds ago every event was read (null: never). It answers while Arc does not |
| `GET /v1/analytics` | The numbers of the Analytics page: the markets, what was traded in all and per day, the USDC of the contract against what it owes, and when each result was proposed, disputed and final. `trading` and `settlements` are null while a part is not known |
| `GET /v1/wallets/{wallet}/orders` | Open orders of a wallet |
| `GET /v1/wallets/{wallet}/portfolio` | Everything about a wallet: USDC, open orders, and for each market it traded in or has an order in: the tokens now, what it paid and got, the fees, and each trade, merge and payout. `complete` is false while a part is not known; `history` is then null for the markets concerned |
| `GET /v1/wallets/{wallet}/markets/{id}` | One wallet in one market: USDC, permission, tokens, orders |
| `POST /v1/orders`, `GET /v1/orders/{hash}` | Place a signed order, and what became of it |
| `POST /v1/orders/{hash}/cancel` | Cancel, with a signature of the same wallet |
| `POST /v1/work` | For our site only, after it has answered its visitor. Does everything that waits: matches, payouts, a transaction without an answer, reading the events. It answers `{"state": "done"}` when nothing waits any more, or `{"state": "waiting"}` after 50 seconds, when the server ends, or when somebody has to look at it. No body. Any number of them at once is harmless |

An order is `waiting`, `matched` (written down, not sent), `sent` (on its way to Arc), `done` or `closed`. `filled` is only what
Arc has confirmed. An order that was cancelled on Arc (`cancelOrder`, `cancelAllOrders`) leaves the list without asking this
server. Reading is public.

`store_unavailable` or `busy` as the answer to a new order does not say that it was not stored. Ask `GET /v1/orders/{hash}`, or send the
same order again: it is never stored twice.

New markets start with a fee of 1%, `LAUNCH_FEE_BPS` in `core/src/lib.rs`. The newer order of a match pays it.

## Adding and hiding a market

For the owner only. Both requests are signed as EIP-712 by a wallet that has `PROPOSER_ROLE` on the exchange; the server asks
Arc for the role each time. There is no password and no key of the server in it. A smart wallet signs with ERC-1271. They are off
unless `EXCHANGE_MARKET_REQUESTS` is `on`, and `marketRequests` in `GET /v1/health` says whether they are.

`POST /v1/markets`

```json
{
  "market": {
    "category": "economics",
    "question": "Will US inflation for January 2027 be 3.0% or higher?",
    "rule": "YES if the 12-month change in the first release is 3.0% or higher. NO if it is lower.",
    "ifUnclear": "If there is no figure by the cancel time, the market is cancelled and every token pays 0.50 USDC.",
    "sourceName": "US Bureau of Labor Statistics",
    "sourceUrl": "https://www.bls.gov/news.release/cpi.nr0.htm",
    "tradingEnds": 1801000000,
    "closeTime": 1801000000,
    "cancelTime": 1801500000,
    "disputeWindow": 86400,
    "bond": "50000000",
    "feeBps": 100
  },
  "wallet": "0x… the wallet that signed",
  "validUntil": 1800000600,
  "signature": "0x…"
}
```

The answer is `{"id": "0x…", "market": {…}}` with status 201, the market as in `GET /v1/markets/{id}` (null when it could not be
read just now). The very same market again changes nothing and answers 200.

`POST /v1/markets/{id}/hide` with `{"wallet": "0x…", "validUntil": 1800000600, "signature": "0x…"}` takes a market off the list and
closes its waiting orders as `expired`. It answers `{"result": "hidden"}`, or `{"result": "not_listed"}` when it is not on the list
(hidden before, or never there). It works only while the market never had a match, and it is for good: the same market cannot be
added again. The words of a market never change, because their hash is on Arc. A mistake is hidden, and a new market with other
words is added.

What is signed, for `signTypedData`. The message has the fields of `market` in this order, and `validUntil`:

```js
const domain = { name: 'Probex Exchange', version: '1', chainId, verifyingContract: exchange }; // as for an order
const types = {
  AddMarket: [
    { name: 'category', type: 'string' },
    { name: 'question', type: 'string' },
    { name: 'rule', type: 'string' },
    { name: 'ifUnclear', type: 'string' },
    { name: 'sourceName', type: 'string' },
    { name: 'sourceUrl', type: 'string' },
    { name: 'tradingEnds', type: 'uint64' },
    { name: 'closeTime', type: 'uint64' },
    { name: 'cancelTime', type: 'uint64' },
    { name: 'disputeWindow', type: 'uint64' },
    { name: 'bond', type: 'uint128' },
    { name: 'feeBps', type: 'uint16' },
    { name: 'validUntil', type: 'uint64' },
  ],
  HideMarket: [
    { name: 'marketId', type: 'bytes32' },
    { name: 'validUntil', type: 'uint64' },
  ],
};
```

`validUntil` is in Arc's time (`now` in `GET /v1/rules`), later than now and at most 3,600 seconds ahead.

| Error | Status | Why |
|---|---|---|
| `bad_request` | 400 | A field is missing, unknown or of another kind |
| `switched_off` | 403 | `EXCHANGE_MARKET_REQUESTS` is not `on` |
| `not_proposer` | 403 | The wallet does not have the role |
| `bad_signature` | 422 | Not signed by this wallet, or for other words, numbers, another chain or exchange |
| `signature_expired`, `valid_too_long` | 422 | `validUntil` has passed, or is more than an hour ahead |
| `bad_words` | 422 | An unknown category, a text that is empty, too long (question 300 characters, rule 2,000, if unclear 1,000, source 100, address 500), has a line break or a space at its ends, or an address without `https://` |
| `bad_times` | 422 | Trading ends after the close, or the close is more than 366 days away |
| `bad_dispute_window` | 422 | Not 1 to 7 days |
| `bad_bond` | 422 | Not 25 to 500 USDC |
| `bad_cancel_time` | 422 | Not between the close + 3 days + the time to dispute, and the close + 30 days |
| `bad_fee` | 422 | Not the fee of new markets, `launchFeeBps` in `GET /v1/rules` |
| `trading_ended` | 422 | `tradingEnds` has passed |
| `market_hidden` | 409 | This very market was hidden |
| `has_matches` | 409 | Hiding: people have tokens in it. The contract can pause it |
| `busy` | 503 | Hiding: a match is on its way. Try again |
| `store_unavailable`, `arc_unavailable` | 503 | Nothing is known. Sending the same request again is harmless |

## Settings of the server

| Name | Value |
|---|---|
| `EXCHANGE_RPC_URL` | The Arc node |
| `EXCHANGE_ADDRESS` | The exchange contract |
| `EXCHANGE_FIRST_BLOCK` | The block the exchange was made in. The server checks it and does not start with another one |
| `EXCHANGE_OPERATOR_KEY` | The key that may send matches. Server only. It cannot take money or decide a result |
| `EXCHANGE_DATABASE_URL` | The Postgres database, `postgres://…`. Server only. Its main, direct address: not one of a copy that only reads, and not one with a pooler in front, which was never tried. Never shown in a log or an error |
| `EXCHANGE_WALLETS` | Whose orders are taken and matched: addresses with commas between them, or the one word `everyone`. One wrong part, and the server does not start |
| `EXCHANGE_SITE_SECRET` | At least 32 characters without spaces, the same in the website's server. Every request then needs the header `Authorization: Bearer …` with it. Never shown in a log or an answer |
| `EXCHANGE_MARKET_REQUESTS` | `on` lets the owner add and hide markets by a signed request. Off if not set |
| `EXCHANGE_CLOSE_ORDERS_BEFORE` | Only after the database was put back, see below. A moment in seconds (`date +%s`) |
| `EXCHANGE_MARKETS` | A file with markets to put on the list at the start, see `server/src/seed.rs`. Not needed |
| `EXCHANGE_LISTEN` | Where it listens, `127.0.0.1:8797` if not set |
| `PORT` | Set by a host such as Vercel. Then the server listens on this port on every address, whatever `EXCHANGE_LISTEN` says, and does not start without `EXCHANGE_SITE_SECRET`. The last answer before a pause also waits up to 3 seconds for a match that is being sent |

It does not start on Arc mainnet while `MAINNET_OPEN` in `server/src/config.rs` is `false`, and never without
`EXCHANGE_DATABASE_URL`, `EXCHANGE_WALLETS` and `EXCHANGE_SITE_SECRET`. On a private chain a missing list means everyone, and
without a secret everybody gets an answer.

## Who may trade

An order of a wallet that is not on the list is refused with 403 `not_invited`, before anything else is looked at. The list
counts again when orders are matched: an order that was stored before its wallet was taken off waits, meets nobody, and is not
in the prices. A match that was already sent is brought to its end. Everything else stays open to every wallet: reading,
cancelling, merging and payouts. The first line of the log says how many may trade, and so does `tradingWallets` in `GET /v1/health`
(null: everyone).

With a secret, a request that does not show it gets 401 `unauthorized`, whatever it asks for. It does not count for the limits
per address: behind a host, a stranger and our site come from the same one.

## The database

Somebody applies `server/migrations/001_orders.sql` to an empty database once. `002_support.sql` adds the table for
the messages of the Support page; until it is there, only `/v1/support` answers with 503. The console's own paths (`/v1/desk/fund`,
`/v1/desk/copy`, `/v1/desk/activity`) are in `server/src/desk.rs`: they sign, send and store nothing. The server never makes or changes a table. At its
start and with every new connection it checks that the tables are there and have its version, that the database can be written,
and that it belongs to this exchange on this chain, which the first start writes down. So every exchange needs a database of its
own, and so does a private chain that was started afresh. Its user needs to read, insert and change rows and to run the functions,
nothing else. A computer other than this one is reached with TLS only, whatever the address says, and its certificate is checked.

### After it was put back to an earlier moment

What happened on Arc reads itself back in. But an order that its wallet cancelled here since that moment waits again, and it is
still signed. So close every waiting order before anything is matched:

1. Pause the exchange on Arc with the pauser wallet (`setPaused(true)`), and stop the server.
2. Put the database back.
3. Set `EXCHANGE_CLOSE_ORDERS_BEFORE` to the time now, in seconds: what `date +%s` prints. Start the server.
4. The log says `… waiting orders from before … were closed`. Their owners see them as cancelled and can place new ones.
5. Look at the list of markets. One that was hidden since that moment is there again: hide it again. Ones that were added since
   are gone: add them again with the same words and times, and they are the same markets. Orders placed since are gone too.
6. Resume the exchange (`setPaused(false)`).

It cannot happen by accident: it needs the setting and the pause, both. While there is something to close and the exchange is not
paused, the server does not start and says why; the same for a moment in the future. Orders from after the moment are never
closed, so the setting may stay there, also over many restarts. A match that was already on its way when the database was saved is
looked up on Arc and never sent twice.

## On a host that pauses programs

Vercel pauses the server when no request is open, starts more than one when it likes, and ends one that is quiet for some minutes.
The server also runs as a program that is always on. The only difference is whether `PORT` is set.

- **Nothing is left to a task in the background.** `POST /v1/work` stays open until everything is done. What is still open then
  goes on with the next request, on any server: the note about the transaction is in the database.
- **The clock.** The one of the computer may stand still during a pause. So each request first asks the database for the time,
  and "fresh", "known" and the limits per minute go by that. When more time has passed there than here, the server stood still:
  it throws away its connections to the database and to Arc, and a reading of events that waits for an old answer begins again.
  When the database does not say the time, everything that was kept counts as old.
- **In the middle of its work.** A server that goes on after a pause does so with answers from before. It can send only bytes that
  were written down, which Arc takes once, and it can change the note or close an order as "cannot be filled" only while it still
  has the turn, by the clock of the database.
- **A start is usual, not rare.** The first page after a start or a quiet time waits up to 6 seconds for the events, when no
  more than 50,000 blocks (about seven hours on Arc) are missing. With more it says at once that the numbers are not known;
  `POST /v1/work` reads the rest.
- The turn runs out after 30 seconds, less than one `POST /v1/work` may take.

## Ending the server

SIGTERM or Ctrl+C (on Windows Ctrl+C or Ctrl+Break) ends it in order. It takes no new connection, answers the requests that are
there, begins no new match or payout, and finishes the transaction under way. When Arc does not answer in time, the note about it
stays in the database and the next server goes on with it. It gives the turn to send back, so the next server need not wait for
that. This takes a moment, 25 seconds at most, and the last line of the log says how it ended. Killing the server loses nothing
either; the next one then waits up to 30 seconds before it sends.

## Checks

```bash
cargo test
cargo clippy --all-targets -- -D warnings
cargo build -p probex-core --target wasm32-unknown-unknown
# With the real contract on a private chain. First: FOUNDRY_PROFILE=arc forge build, in the main folder.
EXCHANGE_OUT="$(cd .. && pwd)/out" cargo test -p probex-server --test anvil -- --ignored

# With a throwaway Postgres on this computer. The tests refuse any other address and make a schema of their own each.
export EXCHANGE_TEST_DATABASE=postgres://user@127.0.0.1:5432/postgres
cargo test                                                              # the same tests, on Postgres instead of memory
cargo test -p probex-server --test store --test postgres -- --ignored   # one of them needs a server with TLS, see the test
# Both: a server that is stopped at every step of a match, and the real program killed twice.
EXCHANGE_OUT="$(cd .. && pwd)/out" cargo test -p probex-server --test restart -- --ignored
```

The rules are the ones in [`test/exchange/examples.json`](../test/exchange/README.md). The contract is tested with the same file.

## Packages

| Package | Why |
|---|---|
| `alloy-primitives`, `alloy-sol-types` | Addresses, hashes, signature recovery, and the contract's types with their signing hashes |
| `alloy` | The same family for the server: talking to the Arc node and signing transactions |
| `axum`, `tokio` | The web address, and waiting between two looks at the chain |
| `serde`, `serde_json` | Reading and writing JSON |
| `tokio-postgres` | Talking to Postgres |
| `tokio-postgres-rustls`, `rustls`, `rustls-platform-verifier` | TLS to the database, with the certificates the computer trusts. `alloy` brings the last two anyway |
| `k256` | Tests only: signing the examples |

`Cargo.lock` fixes every version.
