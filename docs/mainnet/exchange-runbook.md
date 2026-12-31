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
| The server finishes its work inside a request, the website asks for that, and the console has a form to add a market | All three are on the branch `mainnet-trial` |
| The console of the trial site has passkeys and an accounts database of its own | Open, see step 7 |
| There is a local branch `mainnet-trial`. Only there the server and the site may use Arc mainnet. It need not be on GitHub: the server is sent to Vercel from this computer | Reviewed lines, see step 3 |

Rules for every step: no private key and no password in a chat, a file of this repository, a command or a screenshot. Never use
`0x93c55fDC841835fB61b944C6970f334AD4A2A5d6` or `0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5`: they are compromised.

**All commands of the owner in their order**, in PowerShell in the project folder. Lines without `--send` or `--go` only show what would happen. Each one is explained in its step.

```powershell
$bash = "C:\Program Files\Git\bin\bash.exe"                                        # the word bash alone starts another program on Windows
powershell -ExecutionPolicy Bypass -File scripts/deploy/new-wallets.ps1             # 1  four wallets, one password
& $bash scripts/deploy/make-safes.sh <deployer> <signer> <signer> <signer>          # 1  shows both Safes
& $bash scripts/deploy/make-safes.sh <deployer> <signer> <signer> <signer> --send   # 1  makes them
& $bash scripts/deploy/deploy-exchange.sh                                           # 2  shows the contract
& $bash scripts/deploy/deploy-exchange.sh --send                                    # 2  makes it
& $bash scripts/deploy/exchange-host.sh <trading wallet>,<trading wallet>           # 5  shows the server
& $bash scripts/deploy/exchange-host.sh <trading wallet>,<trading wallet> --go      # 5  database, project, settings, server
```

Between them: send USDC to the new wallets, fill in `.env.exchange`, and make one database on the website of Neon. The blocks below that begin with `bash` or `cast` are for the window that `& $bash` alone opens.

## 1. Wallets (Owner)

The contract needs five different ones; the treasury may be the admin Safe. That is the fewest possible.

| Wallet | What it is | What it may do | USDC in it for the trial |
|---|---|---|---|
| Admin, also treasury | **Safe**, 2 of 3 signatures | Changes who has a role, gets the fees | 0 |
| Arbiter | **A second Safe**, 2 of 3, the same signers are fine | Decides disputed results | 0 |
| Proposer | A normal wallet, new | Proposes results | 1 |
| Pauser | Another normal wallet, new | Stops new matches, lowers limits | 1 |
| Operator | A normal wallet, new, only for the server | Sends matches, pays their network fee | 2 |
| Deploying wallet | New, used once | Nothing after the deployment | 1 |
| Two or three wallets to trade with | Any of the owner's own, none from above | Buy, sell, dispute | 45 in all |
| One signer of the Safes | | Sends what two have signed, and pays the network fee | 0.20 |

**The four new wallets** (deploying wallet, proposer, pauser, operator):

```powershell
powershell -ExecutionPolicy Bypass -File scripts/deploy/new-wallets.ps1
```

You choose one password of at least 12 characters and type it twice. The keys go straight into encrypted files in `.foundry\keystores` in your user folder and are never shown. The command prints the four addresses. **Copy the four files and the password to two
different places:** without both the wallets are lost for good.

Then send USDC on Arc mainnet to them, as in the table. The deploying wallet comes first: it also pays for the Safes.

**The two Safes.** The three signers are addresses you already have. Keep them in three places: three accounts of one wallet with one recovery phrase are one signer, not three. A signer is used for nothing else.

```powershell
& $bash scripts/deploy/make-safes.sh <deployer> <signer> <signer> <signer>           # shows the two addresses, sends nothing
& $bash scripts/deploy/make-safes.sh <deployer> <signer> <signer> <signer> --send    # asks for the password twice, once for each Safe
```

It uses Safe's own contracts on Arc and costs about 0.02 USDC. The signers sign nothing here. It ends with `ADMIN_SAFE=` and `ARBITER_SAFE=`, read back from Arc. When it breaks off, start it again: it finds what is there.

**In the browser** the console needs the proposer, and sometimes the pauser. A browser wallet such as MetaMask can take a wallet from its encrypted file: "Import account", "JSON file", the file `probex-proposer` and the password. This was not tried. The pauser also works
without a browser, see step 6.

**Check:** `cast balance <address> --ether --rpc-url https://rpc.mainnet.arc.io` shows the USDC of each wallet.

- To sign with a Safe later, there is the web app at `app.safe.global`, which was not tried, and a way without it: [exchange-emergency.md](exchange-emergency.md#send-something-from-a-safe). Safe's list of networks has Arc, but there it has switched off WalletConnect, its phone app
  and the direct connection to Ledger and Trezor.

## 2. The contract (Owner)

Fill in the addresses in `.env.exchange`: the four of step 1 and the two Safes. `TREASURY` is the admin Safe again. The name `trial` and the limits are there already. No key goes in.

```powershell
Copy-Item mainnet/deploy/exchange.env.example .env.exchange; notepad .env.exchange
& $bash scripts/deploy/deploy-exchange.sh            # shows everything in words and sends nothing
& $bash scripts/deploy/deploy-exchange.sh --send     # the same, asks for the word DEPLOY, then for the password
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

Not for the owner. After the deployment, on the branch `mainnet-trial` and not on `main`, one reviewed change, committed on this computer: `MAINNET_OPEN` in the server, and for the site the exchange address (`MAINNET_EXCHANGE`) and mainnet
open for that copy. Step 5 says when one of them is missing.

The branch does not have to be pushed. Should it ever be, the `vercel.json` in the main folder keeps the project of the website from building it.

## 4. The database (Owner)

One new, empty project on the website of Neon. Not a branch of the testnet project, and not through Vercel ([why](hosting.md#the-database)).

1. Open `https://console.neon.tech`, with the account you have. "New project".
2. Name `probex-exchange`, Postgres version **17**, cloud AWS, region **US East 1 (N. Virginia)**. Leave everything else as it is. Create.
3. "Connect". Switch **"Connection pooling" off**. Copy the address that begins with `postgresql://`. Do not send it to anybody: it holds the password.

Nothing else is typed there. The tables are made in step 5, which asks for this address and shows nothing while you paste it.

Three things keep it apart from testnet: the script refuses a database with other tables, every database in the website's settings files, and the pooled address; the server reads only `EXCHANGE_DATABASE_URL`, a name the
website does not have; and the server writes its chain and contract into the empty database and refuses one that belongs to another. The website never gets this address.

**A copy** before each new version of the server and once a week: `& $bash scripts/deploy/exchange-database.sh backup <a folder outside the project>`. The orders in it are signed and still valid, so keep it private. `check` instead of `backup` shows
whose database it is.

## 5. The server (Owner)

```powershell
& $bash scripts/deploy/exchange-host.sh <trading wallet>,<trading wallet>          # shows what it would do, asks nobody, changes nothing
& $bash scripts/deploy/exchange-host.sh <trading wallet>,<trading wallet> --go
```

With `--go` you type the password of the operator wallet and paste the address of the database. Both stay hidden. Then it works alone, some minutes for the first build:

1. It opens the operator's file and compares the key with the operator of the contract. It looks at the database, and makes the tables when it is empty.
2. It makes the project `probex-exchange` on Vercel, without a connection to GitHub, and sets all values. The key, the address of the database and the secret between site and server go in as Secrets: nobody can read them there afterwards.
3. It sends the folder `mainnet` of the last commit and waits for the build.
4. It writes the address of the server and the secret into `.env.local`, for the trial site on this computer. Git ignores that file.
5. It asks the server without the secret, which must be refused, and with it. It ends with "Done" only when chain, exchange, operator and the number of wallets are right.

It never touches the project of the website. Running it again is safe, also after a new commit: that is how a new version of the server is sent.

| If it stops | Then |
|---|---|
| Before "Project" | Nothing was changed on Vercel. Repair what the line says, start again |
| "Vercel did not finish" | The first build of this container is a test. `vercel logs --project probex-exchange`, or the project on vercel.com, says what is wrong |
| "the server does not answer" | The same log. A wrong first block, a wallet without the role or another exchange in the database are named there. The free plan keeps it for one hour |
| "without the secret", "another ... than expected" | `vercel project pause probex-exchange`, at once |

**Check:** theprobex.xyz looks as before, and its project on Vercel has no new deployment.

## 6. Try to stop it, before any money is in (Owner)

```bash
export RPC=https://rpc.mainnet.arc.io EX=<the exchange, from the record>
cast send $EX "setPaused(bool)" true --account probex-pauser --rpc-url $RPC
cast call $EX "paused()(bool)" --rpc-url $RPC          # true
cast send $EX "setPaused(bool)" false --account probex-pauser --rpc-url $RPC
```

## 7. The website and the first markets (Owner)

`theprobex.xyz` stays as it is, with mainnet closed. The trial site runs on the owner's computer from the branch
`mainnet-trial`, in the same folder in which step 5 was run, because the address of the server and the secret are in its `.env.local`. None of it goes to `main` before the public opening.

```powershell
npm run build; npm start          # then open http://localhost:3000 and switch to mainnet. Ctrl+C ends it
```

Besides what step 5 wrote, `.env.local` needs `NEXT_PUBLIC_ARC_NETWORK=testnet`, `NEXT_PUBLIC_NETWORK_SWITCH=true`, `SITE_URL=http://localhost:3000`, and for the console the settings that `.env.example` explains: `ADMIN_CONSOLE_PATH`,
`ADMIN_RP_ID=localhost`, `ADMIN_SETUP_CODE` and `DATABASE_URL_ACCOUNTS`. **The accounts database must be another one than that of theprobex.xyz:** a passkey made for this computer must not open the public console. Who makes it, and when, is not settled yet.
This way of starting the site was not tried in full.

Then put four markets on the list, in the console under Markets. The owner signs each one with the **proposer** wallet in the browser; the server asks Arc whether it has the role. All four: 24 hours to dispute, a bond of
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
| 4 | Switch the server off (`vercel project pause probex-exchange`; `resume` instead of `pause` switches it on). Market C closes. Pause the exchange and propose the right result without the server. Then switch both on again | Both work. The result can be disputed for 24 hours |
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
| 5 | Save a copy of the database (step 4). `vercel project pause probex-exchange` | The old server is off |

If a market of the trial is still open, pause the exchange anyway and let that market end: a pause stops new matches only. The new contract may already be made then, but the server cannot be switched before
the last payout, or the payouts must be made by hand from the console.

**Then the second contract.**

| | Do | Why |
|---|---|---|
| 1 | Make a **new deploying wallet**, with about 1 USDC | The script refuses one that has made a contract |
| 2 | Keep the settings of the trial as `.env.exchange.trial`. In `.env.exchange` change the name to `opening`, the deploying wallet, the reviewed commit and the limits | The record of the trial stays as it is. The new one is `deployments/arc-5042-exchange-opening.json` |
| 3 | Step 2 again, from the dry run on | The script stops as long as the trial is not paused |
| 4 | Step 4 again: **a new, empty project** in Neon, now on the paid plan | One database belongs to one exchange. The old one is refused |
| 5 | Delete the line `EXCHANGE_SITE_SECRET` in `.env.local`, so that a new one is made. `vercel project resume probex-exchange`. Then in PowerShell `$env:EXCHANGE_NAME = "opening"` and step 5 again, with the owner's wallets | It takes the new address and first block from the record of the opening, and sets everything anew |
| 6 | The new address (`MAINNET_EXCHANGE`) and the new secret in the site | Orders are signed for one contract. One that was signed for the trial is worth nothing on the new one |
| 7 | Step 6 again, then one small bet between two of the owner's wallets | Everything works before a stranger comes |
| 8 | Vercel Pro, a private Arc address, the texts of the site, the reviewed lines of step 3 on `main`. At last `EXCHANGE_WALLETS` becomes `everyone` | Start with 3 to 5 markets |

**The same wallets can be used again:** both Safes, the proposer, the pauser and the operator. Their roles in one contract have nothing to do with the other. Two exceptions:

- The deploying wallet, see above.
- **The operator must never work for two running servers.** Each would count the transactions of this wallet alone, and they would replace each other's. So the old server is off before the new one starts. If the old one
  has to go on for a while, the new one needs an operator wallet of its own. The same if there is the smallest doubt about its key.

After the switch never use "Rollback" to a version from the trial: it would come back with the old address and the old database.

## What it costs

Measured on a private copy of Arc mainnet and on Arc's own node (estimates only, nothing sent) on 30 and 31 December 2026. Arc's fee was 25 gwei; its lowest is 20.

| Once | Gas | USDC |
|---|---|---|
| The contract | 5,410,049 | **0.14**. The wallet must hold 0.33, because the command allows twice the price of the moment |
| Two Safes, used for both contracts | 295,898 each | 0.015 |
| The contract of the opening | about the same | **0.14**, from a new deploying wallet with about 1 USDC |

| Each time | USDC | Paid by |
|---|---|---|
| A match of two orders | 0.006 to 0.009 | The operator wallet |
| An order that meets 10 waiting ones | 0.027 | The operator wallet |
| Pay 10 winners, 50 winners | 0.008, 0.033 | The operator wallet |
| Propose, pause | about 0.001 | The wallet that does it |
| Dispute, rule | about 0.003 | The disputer, the arbiter |

2 USDC in the operator wallet are enough for more than 200 matches. Hosting and the database cost nothing during the trial. From the opening on about 20 to 40 dollars a month: [hosting.md](hosting.md).
