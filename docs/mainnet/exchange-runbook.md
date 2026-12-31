# The exchange on Arc mainnet: from nothing to a private trial

For the owner of Probex. Work from top to bottom and stop at the first thing that is not as written. **Nothing below has been
done yet.** Steps marked **Owner** need the owner in person: a wallet, a password, real USDC or an account.

The trial: only the owner's own wallets, about 50 USDC, one week. Its contract can never hold more than 50 USDC in bets. **The public opening gets a second contract**, with its own limits and with
everything the trial taught us: [step 9](#9-after-the-trial-the-exchange-of-the-opening-owner). Everything was practised on a private copy of Arc on
30 December 2026: [the numbers](#what-it-costs).

## 0. Before anything

| Must be true | Proof |
|---|---|
| The review of the contract is finished and every change it asked for is in | The commit it names. That is `EXCHANGE_REVIEWED_COMMIT` |
| The server keeps orders in Postgres, takes orders only from listed wallets and answers only our site | [private-trial.md](private-trial.md) |
| The server finishes its work inside a request, and the website asks for that (`POST /v1/work`, see [hosting.md](hosting.md)) | A reviewed change |
| The website can use a server that is not on the same computer, and the console has a form to add a market | Reviewed changes |
| There is a branch `mainnet-trial` on GitHub (**Owner:** yes to the push). Only there the server and the site may use Arc mainnet | Four reviewed lines, see step 3 |

Rules for every step: no private key and no password in a chat, a file of this repository, a command or a screenshot. Never use
`0x93c55fDC841835fB61b944C6970f334AD4A2A5d6` or `0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5`: they are compromised.

On Windows open PowerShell in the project folder and type `& "C:\Program Files\Git\bin\bash.exe"` first. The word `bash` alone
starts another program there.

## 1. Wallets (Owner)

The contract needs five different ones; the treasury may be the admin Safe. That is the fewest possible.

| Wallet | What it is | What it may do | USDC in it for the trial |
|---|---|---|---|
| Admin, also treasury | **Safe**, 2 of 3 signatures | Changes who has a role, gets the fees | 0 |
| Arbiter | **A second Safe**, 2 of 3, the same signers are fine | Decides disputed results | 0 |
| Proposer | A normal wallet in the browser | Proposes results | 1 |
| Pauser | Another normal wallet in the browser | Stops new matches, lowers limits | 1 |
| Operator | A normal wallet, new, only for the server | Sends matches, pays their network fee | 2 |
| Deploying wallet | New, used once | Nothing after the deployment | 1 |
| Two or three wallets to trade with | Any of the owner's own, none from above | Buy, sell, dispute | 45 in all |
| One signer of the Safes | | Sends what two have signed, and pays the network fee | 0.20 |

- **Safe is on Arc mainnet.** Safe's own list of networks has Arc (chain 5042) with its service for signatures, and its contracts 1.4.1 and 1.5.0 are there. A Safe
  made with them was used on a private copy of Arc; the web app at `app.safe.global` itself was not tried. Making one costs under 0.01 USDC. On Arc the app has switched off
  WalletConnect, its phone app and the direct connection to Ledger and Trezor. So plan with three accounts in browser wallets.
- Keep the three signers in three places, for example this computer, a second device and a written copy in a safe place. Three accounts of one
  wallet with one recovery phrase are one signer, not three. A signer is used for nothing else.
- The pauser must work when everything else is down. Make it in the browser wallet, then import it once here as well:
  `cast wallet import probex-pauser --interactive`. The key is typed in the terminal, shows nowhere, and is stored encrypted.
- The deploying wallet the same way: `cast wallet import probex-deployer --interactive`. Then
  `cast wallet address --account probex-deployer` asks for the password and must show the right address.

**Check:** open both Safes in the app. Each says "2 out of 3" and has no module. Send a tiny amount from the proposer and the pauser
to themselves, so it is certain that their keys work.

## 2. The contract (Owner)

Copy `mainnet/deploy/exchange.env.example` to `.env.exchange` in the main folder, and fill in the addresses. The name `trial` and the limits are there already. No key goes in.

```bash
bash scripts/deploy/deploy-exchange.sh            # shows everything in words and sends nothing
bash scripts/deploy/deploy-exchange.sh --send     # the same, asks for the word DEPLOY, then for the password
```

**Check before typing DEPLOY:** every address, and the limits: 10 / 25 / 50 in **both** lines, from the start and permanent. Nobody can ever raise
them, the admin Safe included.

It stops by itself on a wrong chain or USDC, a missing, compromised or testnet wallet, one wallet for two roles, an admin or
arbiter that is not a Safe with 2 signatures, a Safe signer that is used for something else, more than 1,000 USDC in total, a contract other than the
reviewed one, too little USDC, when there is an exchange with this name or from this deploying wallet already, and when an earlier exchange is not paused.

**Check after:** the last lines say "Read back from Arc" and "The deploying wallet has no role and no power". They come from Arc, not from
the computer. The address, the first block and all settings are now in `deployments/arc-5042-exchange-trial.json`. Commit that file and the one
ending in `.source.json`.

| If | Then |
|---|---|
| It stops before "Sent" | Nothing happened. Read the line, repair it, start again |
| It breaks off after "Sent", or says forge did not finish | Do **not** send again. `bash scripts/deploy/deploy-exchange.sh --check <transaction>` |
| The check says something differs | Do not use this exchange. Nobody has USDC in it. Start again with a new deploying wallet |

**Show the source on the explorer.** Open the contract's page on `https://explorer.arc.io`, choose to verify it, "Standard JSON input", compiler
0.8.35, and upload the `.source.json` file. The settings of the constructor are in the record. The same file works at `https://verify.sourcify.dev`. Doing it with a command does not
work today: the explorer refuses programs ([open issue](https://github.com/circlefin/arc-node/issues/425)). The upload itself could not be tried before there is a contract; that the file
gives exactly the deployed code was checked in the practice run.

Afterwards send what is left in the deploying wallet to the operator. It is not needed any more.

## 3. The branch of the trial

The opening is one commit, ready on the branch `trial-open`: `MAINNET_OPEN` in the server and `status` of mainnet for the site. After the deployment it is joined into
`mainnet-trial`, from which Vercel builds the server. It never goes to `main`: the tests that say that mainnet is closed fail with it, and that is meant so. Then one line is
filled in and committed: `MAINNET_EXCHANGE` in `src/lib/networks.ts`, with
the `exchange` of `deployments/arc-5042-exchange-trial.json`. The `firstBlock` of that file goes only into the server's setting `EXCHANGE_FIRST_BLOCK` (step 5).

The same commit switches `mainnet-trial` off under `"git": { "deploymentEnabled": … }` in the `vercel.json` of the main folder. Without it the project of the website would build a preview
of the site with mainnet open. **Owner:** yes to pushing the branch.

**Check** after the push: the website's project on Vercel shows no new deployment.

## 4. The database (Owner)

A new project in Neon, only for the exchange: Postgres 17, region AWS US East (Virginia). Not a branch of the testnet project. Copy its
**direct** address, the one without `-pooler`.

```bash
export PG_BIN=<the folder with psql and pg_dump, version 17>
bash scripts/deploy/exchange-database.sh try      # makes every table and takes it back
bash scripts/deploy/exchange-database.sh apply    # for good, after the word YES
bash scripts/deploy/exchange-database.sh check
```

**Check:** the last command names the tables and says "not used by any exchange yet".

Three things keep it apart from testnet: the script refuses a database that has any table and every database named in the website's settings files; the server reads
only `EXCHANGE_DATABASE_URL`, a name the website does not have; and the server writes its chain and contract into the empty database and
refuses one that belongs to another. The website never gets this address.

**A copy** before each new version of the server and once a week: `bash scripts/deploy/exchange-database.sh backup <a folder outside the project>`.
The orders in it are signed and still valid, so keep it private.

## 5. The server (Owner)

Why Vercel, and the page behind every setting: [hosting.md](hosting.md).

1. In Vercel: Add New, Project, this repository. Give it a name of its own, and `mainnet` as root folder. **Do not touch the project of the website.**
2. In its settings: Environments, Production, branch `mainnet-trial`. Build and Deployment, Ignored Build Step, "Only build production". Deployment Protection, Standard Protection.
3. Under Environment Variables, only for Production. Type the secret ones there and nowhere else, as type **Secret**: afterwards nobody can read them, not even you.

| Name | Type | Value |
|---|---|---|
| `PORT` | Config | `10000` |
| `EXCHANGE_RPC_URL` | Secret | `https://rpc.mainnet.arc.io` for the trial. A private Arc address before the opening |
| `EXCHANGE_ADDRESS`, `EXCHANGE_FIRST_BLOCK` | Config | From the record |
| `EXCHANGE_WALLETS` | Config | The trading wallets of the trial, with commas between them |
| `EXCHANGE_MARKET_REQUESTS` | Config | `on`, so the owner can add markets with a signature of the proposer wallet |
| `EXCHANGE_OPERATOR_KEY` | Secret | The key of the operator wallet. The only secret that can sign. It cannot take USDC from anybody or decide a result |
| `EXCHANGE_DATABASE_URL` | Secret | The address from step 4 |
| `EXCHANGE_SITE_SECRET` | Secret | A new random one: `openssl rand -hex 32`. The same goes into the settings of the trial site |

4. Deployments, Redeploy. A changed setting counts only after a new deployment.

**Check:** the build is green and from the branch `mainnet-trial`. The address of the project answers `unauthorized` in a browser, because a browser has no secret. In the console of the trial
site the server answers, says how many wallets may trade, and names the operator wallet. Run step 4's `check` again: it now names our exchange. The website's project is unchanged.

A server with a wrong first block, a wallet without the role, a database of another exchange, no list or no secret does not start. Its log on Vercel says why. The free plan keeps the log for one hour.

## 6. Try to stop it, before any money is in (Owner)

```bash
export RPC=https://rpc.mainnet.arc.io EX=<the exchange, from the record>
cast send $EX "setPaused(bool)" true --account probex-pauser --rpc-url $RPC
cast call $EX "paused()(bool)" --rpc-url $RPC          # true
cast send $EX "setPaused(bool)" false --account probex-pauser --rpc-url $RPC
```

## 7. The website and the first markets (Owner)

`theprobex.xyz` stays as it is, with mainnet closed. On the branch `mainnet-trial`, copy `.env.trial.example` to `.env.trial`, fill in the address of the server and the secret, and start:

```bash
npm run trial -- --check    # only looks whether everything is there and the server fits
npm run trial               # builds the site after a change, then starts it at http://localhost:3105
```

It says what is missing, where the console is, and in which file the code for registering the passkey stands. The passkeys are kept in `.probex-trial` in the user folder.

None of that branch goes to `main` before the public opening.

Then put four markets on the list. The owner signs each one with the **proposer** wallet; the server asks Arc whether it has the role. All four: 24 hours to dispute, a bond of
25 USDC, a cancel time 4 days after the close (the shortest there is), and a question whose answer is known at the close.

| Market | Closes on | For |
|---|---|---|
| A | Day 2 | The normal way: right result, nobody disputes |
| B | Day 2 | A wrong result, a dispute and a ruling |
| C | Day 4 | Selling and merging |
| D | Day 1 | No result at all |

**Check:** `theprobex.xyz` still says that mainnet is not open. The local site shows the four markets with the right words, times and bond. The words can never be changed. A market with a mistake can be
hidden until its first match.

## 8. The trial week (Owner)

| Day | Do | Must be true afterwards |
|---|---|---|
| 1 | Give the exchange permission for 10 USDC, not more, from two wallets. In each market they take opposite sides, for a few USDC | Both see their tokens. The USDC of the exchange equals what it owes |
| 1 | Place an order and cancel it. Place one from a wallet that is not on the list | Cancelled; refused |
| 1 | Let an order wait and do nothing for 10 minutes, so that Vercel ends the server. Then open the page | The order is still there. The first answer may take a little longer |
| 1 | Match two orders and close the browser at once. Open it again after 2 minutes | The match is done, once |
| 2 | Market A closes. Propose the right result | The site shows how long it can be disputed: 24 hours |
| 2 | Market B closes. Propose a **wrong** result, dispute it with a trading wallet (bond 25 USDC) | The site shows the dispute. Nobody is paid |
| 3 | When the 24 hours of market B are over, not before: rule it right with the arbiter Safe | The right side is paid and the bond is back |
| 3 | Finalize market A | The winner is paid without doing anything |
| 3 | Sell tokens in market C. Merge a YES and a NO | USDC in the wallet, equal to the portfolio page |
| 4 | Switch the server off (Vercel, the project, "Pause Project"). Market C closes. Pause the exchange and propose the right result without the server. Then switch both on again | Both work. The result can be disputed for 24 hours |
| 5 | Finalize market C. Market D got no result, and its cancel time has come: cancel it | C pays its winner. In D every token pays 0.50 |

Every evening look at Usage on Vercel: the free plan is shared with theprobex.xyz, and when it is used up both stop. Then compare two numbers. The first may never be smaller than the second:

```bash
cast call 0x3600000000000000000000000000000000000000 "balanceOf(address)(uint256)" $EX --rpc-url $RPC
cast call $EX "owed()(uint256)" --rpc-url $RPC
```

If one step fails: pause, and go to [exchange-emergency.md](exchange-emergency.md).

## 9. After the trial: the exchange of the opening (Owner)

The contract of the trial cannot grow. The opening gets a new one, planned with 1,000 USDC in total. Nothing has to wait 2 days for that. The decision to open is one of its own, with a review of
everything the trial changed.

**First end the trial.**

| | Do | Must be true afterwards |
|---|---|---|
| 1 | All four markets are final and everybody is paid | `cast call $EX "totalLocked()(uint256)" --rpc-url $RPC` is 0, and so are `totalBonds()` and `totalUnpaid()` |
| 2 | Each trading wallet: `cancelAllOrders()`, and its permission back to 0 ([how](claim-from-the-contract.md#leave-completely)) | Nothing can be taken from it any more |
| 3 | Pause the exchange, for good | `paused()` is true. Results and payouts would still work |
| 4 | Send the fees: `cast send $EX "sendFees()" --account <any wallet> --rpc-url $RPC` | The admin Safe has them, and `owed()` is 0 |
| 5 | Save a copy of the database (step 4). Vercel, the project of the server: "Pause Project" | The old server is off |

If a market of the trial is still open, pause the exchange anyway and let that market end: a pause stops new matches only. The new contract may already be made then, but the server cannot be switched before
the last payout, or the payouts must be made by hand from the console.

**Then the second contract.**

| | Do | Why |
|---|---|---|
| 1 | Make a **new deploying wallet**, with about 1 USDC | The script refuses one that has made a contract |
| 2 | Keep the settings of the trial as `.env.exchange.trial`. In `.env.exchange` change the name to `opening`, the deploying wallet, the reviewed commit and the limits | The record of the trial stays as it is. The new one is `deployments/arc-5042-exchange-opening.json` |
| 3 | Step 2 again, from the dry run on | The script stops as long as the trial is not paused |
| 4 | Step 4 again: **a new, empty database**, now on the paid plan | One database belongs to one exchange. The server refuses the old one |
| 5 | On Vercel, in the project of the server: the new `EXCHANGE_ADDRESS`, `EXCHANGE_FIRST_BLOCK`, `EXCHANGE_DATABASE_URL` and a new `EXCHANGE_SITE_SECRET`. Redeploy, then resume the project | Check it as in step 5. `EXCHANGE_WALLETS` keeps the owner's wallets for now |
| 6 | The new address (`MAINNET_EXCHANGE`) and the new secret in the site | Orders are signed for one contract. One that was signed for the trial is worth nothing on the new one |
| 7 | Step 6 again, then one small bet between two of the owner's wallets | Everything works before a stranger comes |
| 8 | Vercel Pro, a private Arc address, the texts of the site, the reviewed lines of step 3 on `main`. At last `EXCHANGE_WALLETS` becomes `everyone` | Start with 3 to 5 markets |

**The same wallets can be used again:** both Safes, the proposer, the pauser and the operator. Their roles in one contract have nothing to do with the other. Two exceptions:

- The deploying wallet, see above.
- **The operator must never work for two running servers.** Each would count the transactions of this wallet alone, and they would replace each other's. So the old server is off before the new one starts. If the old one
  has to go on for a while, the new one needs an operator wallet of its own. The same if there is the smallest doubt about its key.

After the switch never use "Rollback" to a version from the trial: it would come back with the old address and the old database.

## What it costs

Measured on a private copy of Arc mainnet and on Arc's own node (estimates only, nothing sent) on 30 December 2026. Arc's fee was 25 gwei; its lowest is 20.

| Once | Gas | USDC |
|---|---|---|
| The contract | 5,363,060 | **0.13**. The wallet must hold 0.33, because the command allows twice the price of the moment |
| Two Safes, used for both contracts | 295,898 each | 0.015 |
| The contract of the opening | about the same | **0.13**, from a new deploying wallet with about 1 USDC |

| Each time | USDC | Paid by |
|---|---|---|
| A match of two orders | 0.006 to 0.009 | The operator wallet |
| An order that meets 10 waiting ones | 0.027 | The operator wallet |
| Pay 10 winners, 50 winners | 0.008, 0.033 | The operator wallet |
| Propose, pause | about 0.001 | The wallet that does it |
| Dispute, rule | about 0.003 | The disputer, the arbiter |

2 USDC in the operator wallet are enough for more than 200 matches. Hosting and the database cost nothing during the trial. From the opening on about 20 to 40 dollars a month: [hosting.md](hosting.md).
