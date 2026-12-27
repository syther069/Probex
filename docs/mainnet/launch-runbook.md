# Mainnet launch runbook (owner)

Work from top to bottom. Nothing below has been done on Arc mainnet yet, and every step marked **Owner** needs the
owner in person: it uses a wallet, a key, real USDC or a production setting.

Never paste a key into a chat, a command, a file in the repo or a screenshot. Never use the wallets
`0x93c55fDC841835fB61b944C6970f334AD4A2A5d6` and `0xA53Ad24909d9E5f4eE015b90EAA0fbA5C0B9A9a5`: they are compromised, and
the deploy script and the site refuse them.

## 1. Gates

Each one needs proof. A date never replaces a gate.

| Gate | Proof |
|---|---|
| External audit of `src/contracts/v3` | A report, with every High and Medium finding fixed or accepted in writing |
| Rehearsal on Arc Testnet, 14 days | V3 there ran create, trade, price result, event result, a dispute, a cancel and claims. The site serves V3 only on mainnet today, so this needs a small code change first (see "Rehearsal" below) |
| Keys and Safes | Step 2 is done and the deployer holds no role |
| Result checks | A wrong result was proposed on purpose in the rehearsal, the console flagged it, and it was disputed |
| Console | Two passkeys registered, sign-in and the 404 for strangers checked on the real site |

Decide before the audit, because the contracts can never change it afterwards: the three permanent maximums
(`HARD_MAX_*`), and that a market without seed opens at 50/50 with whoever adds the first liquidity.

## 2. Wallets (Owner)

Make new ones on a clean device. None may have been used on testnet.

| Wallet | Kind | Setting for the deploy script | Holds |
|---|---|---|---|
| Deployer | Hot, used once | `DEPLOYER_ADDRESS` | About 2 USDC for fees |
| Admin | Safe 1.4.1, 2 of 3 | `PROTOCOL_ADMIN` | A little for fees |
| Arbiter | Safe 1.4.1, 2 of 3, other signers if you can | `SETTLEMENT_ARBITER` | A little for fees |
| Treasury | Safe 1.4.1, at least 2 signatures | `PROTOCOL_TREASURY` | Fees and lost bonds arrive here |
| Market creator | Hot | `MARKET_CREATOR` | The seed for a few markets, and fees |
| Resolution operator | Hot | `RESOLUTION_OPERATOR` | 2 USDC |
| Result proposer | Hot | `SETTLEMENT_PROPOSER` | 2 USDC |
| Pause guardian | Hot | `PAUSE_GUARDIAN` | 2 USDC |
| Dispute wallet | Hot or hardware, holds no role | none | 100 USDC: two dispute bonds of 50 |

The Safes must have no modules, and no hot wallet may sign for them. The deploy script checks this and stops if not.

## 3. Databases (Owner)

Make two new, empty Neon databases: one for mainnet and one for accounts (console passkeys and sessions). The database in
use today stays the testnet one. Put both addresses in `.env.local`, then:

```bash
# Mainnet: all tables. Without --apply it only tries. It refuses a database that already has tables.
node scripts/setup-empty-database.mjs --network mainnet
node scripts/setup-empty-database.mjs --network mainnet --apply --yes

# Accounts: one file. The same two steps.
node scripts/apply-migration.mjs db/migrations/accounts/001_admin_console.sql --accounts
node scripts/apply-migration.mjs db/migrations/accounts/001_admin_console.sql --accounts --apply --yes
```

Later migrations go in one file at a time with `scripts/apply-migration.mjs <file> --network mainnet`: first without, then
with `--apply --yes`.

## 4. Console (Owner)

Do this **before** deploying a version without the old `/ops` pages, or nothing can be approved.

1. Set `ADMIN_CONSOLE_PATH`, `ADMIN_RP_ID`, `ADMIN_SETUP_CODE` and `DATABASE_URL_ACCOUNTS`. `.env.example` explains each.
2. Apply `018_admin_audit.sql` and `019_admin_actions.sql` to the testnet database too.
3. Deploy, open the console path, register two passkeys on two devices, then remove `ADMIN_SETUP_CODE` and
   `OPS_ADMIN_SECRET`.

## 5. Deploy the contracts (Owner)

Fill in a private copy of `.env.mainnet.example`. The rules addresses and hashes in it are ready, once
those files are on the site: `scripts/deploy/deploy-v3.sh mainnet` compares them. `ORACLE_MIN_LIVENESS` is 24 hours, and this
step fixes it for good. Import the deployer once with
`cast wallet import probex-deployer --interactive`. Then, from the exact commit that was audited:

```bash
export RPC=https://rpc.mainnet.arc.io
export GIT_COMMIT=$(git rev-parse HEAD)
cast chain-id --rpc-url $RPC                               # must print 5042

# Dry run: sends nothing. Read the file it writes in deployments/dry-run/.
forge script script/DeployProbexV3.s.sol --rpc-url $RPC --sender $DEPLOYER_ADDRESS

# For real.
forge script script/DeployProbexV3.s.sol --rpc-url $RPC --account probex-deployer --sender $DEPLOYER_ADDRESS --broadcast
```

If the second command stops halfway, delete `deployments/arc-5042-v3.json` before trying again. When it is done:

1. Commit `deployments/arc-5042-v3.json`.
2. From the admin Safe, call `acceptOwnership()` on the settlement oracle.
3. After 2 days, from the admin Safe, call `acceptDefaultAdminTransfer()` on the factory, the category registry, the oracle
   policy registry and the fee controller.
4. Verify the source of all eight contracts on `https://explorer.arc.io`.
5. Move what is left out of the deployer wallet and delete its key.

Check it by reading the chain, not the file:

```bash
export FACTORY=<factory>  ORACLE=<settlement oracle>
cast call $ORACLE "owner()(address)" --rpc-url $RPC        # the admin Safe
cast call $ORACLE "proposer()(address)" --rpc-url $RPC
cast call $ORACLE "arbiter()(address)" --rpc-url $RPC      # the arbiter Safe
cast call $FACTORY "defaultAdmin()(address)" --rpc-url $RPC
cast call $FACTORY "maxMarketCollateral()(uint256)" --rpc-url $RPC      # 1000000000 = 1,000 USDC
cast call $FACTORY "maxProtocolCollateral()(uint256)" --rpc-url $RPC    # 10000000000 = 10,000 USDC
```

## 6. Settings on Vercel (Owner)

The names are the same whether one site serves both networks (`NEXT_PUBLIC_ARC_NETWORK=testnet` with
`NEXT_PUBLIC_NETWORK_SWITCH=true`) or mainnet gets its own site (`NEXT_PUBLIC_ARC_NETWORK=mainnet`).

| Setting | Value |
|---|---|
| `NEXT_PUBLIC_MARKET_FACTORY_ADDRESS_MAINNET`, `NEXT_PUBLIC_MARKET_ROUTER_ADDRESS_MAINNET` | `factory` and `router` from the deployment file |
| `NEXT_PUBLIC_MARKET_DEPLOYMENT_BLOCK_MAINNET` | `indexFromBlock` from the same file |
| `DATABASE_URL_MAINNET`, `DATABASE_URL_ACCOUNTS` | The two databases from step 3. On every site that shows mainnet |
| `ARC_RPC_URL_MAINNET` | A private Arc RPC address. The public one refuses bursts, and the 500 USDC check reads a whole day of blocks |
| `NEXT_PUBLIC_ARC_RPC_URL_MAINNET` | The RPC that browsers use. It is public, so no address with a secret in it |
| `V2_INDEX_CHUNK_SIZE` | `9000`. "Update site" then catches up in fewer steps |
| `MARKET_CREATOR_PRIVATE_KEY_MAINNET`, `RESOLVER_PRIVATE_KEY_MAINNET`, `SETTLEMENT_PROPOSER_PRIVATE_KEY_MAINNET`, `PAUSE_GUARDIAN_PRIVATE_KEY_MAINNET` | The four hot keys. Mark them Sensitive |
| `ENABLE_X_INTENTS_SETTLE` | `true`: the console can settle |
| `ENABLE_MAINNET_MARKET_CREATION` | `true` only when you are ready to create the first market |
| `ENABLE_MAINNET_LISTINGS` | `true` to list planned markets. Opening one also needs `ENABLE_MAINNET_MARKET_CREATION` |
| `X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET` | `10` to `100`, or `0` for markets without seed. For a listing you pick the seed when you open it |
| `ARCSIGNAL_V2_DISPUTE_BOND_USDC` | `50`. At least `ORACLE_MIN_BOND` |
| `COINGECKO_API_KEY` | Prices at close come from here. Without a key CoinGecko limits us sooner |
| `NEXT_PUBLIC_SEED_WALLETS` | Your wallet, so that "Add seed" shows for you only |
| `TRADE_BLOCKED_COUNTRIES_MAINNET` | Empty for off, or codes such as `KP,IR`. It reads the country Vercel reports, so putting another proxy in front changes what it sees |

Also add a Vercel Firewall rate limit for `/api/trade-check`. The page is public, and each call reads the chain.

`NEXT_PUBLIC_` values are built into the site: redeploy after changing one.

## 7. Open

Opening is a pull request:

1. `src/lib/networks.ts`: mainnet `status` from `prelaunch` to `live`.
2. The texts that say mainnet is not open: `TERMS.md`, `PRIVACY.md`, `src/app/guide/page.tsx`,
   `content/docs/arc-mainnet.md`, `content/docs/mainnet-resources.md`, `docs/mainnet/`, `README.md`. If the terms change,
   change `TERMS_DATE` in `src/lib/terms-acceptance.ts` too, so everyone accepts them again.
3. The tests that expect `prelaunch`. Read each one before changing it.

After it is deployed, before telling anyone:

1. Publish one price listing, ask for it from a normal wallet, and open it with 10 USDC of seed. Press **Update site** in the console.
2. From a normal wallet: buy YES for 1 USDC, buy NO for 1 USDC, sell one of them.
3. In the console: pause trading, see that the site refuses a buy, resume.
4. Let the market close. Request, propose, wait 24 hours, finalize, update the site, claim.

Only then invite people. For the first two weeks: 3 to 5 markets, the launch caps, a small group.

## 8. Every day

Nothing runs by itself, and nobody is alerted.

| When | In the console |
|---|---|
| A market has closed | **Settlement**: request the result, then propose it. Do price markets within a day of the close: CoinGecko keeps close prices for about a day. If Chainlink has no price after the close yet, wait. It can take up to 26 hours |
| **While a result can be disputed** (24 hours) | Open **Settlement** again at least once. It compares every proposed price with Chainlink and shows a wrong one first. If nobody looks, a wrong result becomes final |
| The dispute time is over | **Finalize** |
| After settling, and once a day | **Update site**. If the site is far behind the chain, portfolios cannot show cost and profit |
| Once a week | Fee money in the operator, proposer, creator and guardian wallets. Keep at least 1 USDC in each |

A result can be proposed for about 2 days after a price market closes. After that the oracle refuses it, and the market is
cancelled at its cancel time: every token then pays 0.50 USDC.

If a dispute was never decided and the market was cancelled, the arbiter still decides where the bond goes. After
30 days without a decision, anyone can send it back to the disputer.

## Rehearsal on Arc Testnet

`src/lib/networks.ts` ties testnet to V2.1. To rehearse V3 there:

1. Make a separate set of test wallets. Never reuse them on mainnet, and add them to `_isTestnetWallet` in the deploy script.
2. Deploy with `EXPECTED_CHAIN_ID=5042002`. The script writes `deployments/arc-5042002-v3.json`.
3. In a separate branch and site, set the testnet `version` to `v3` and the testnet market addresses. Give it its own
   database.
4. Arc Testnet has no Chainlink feeds in the site's settings, so the price check needs test feeds or runs without that
   second look. Decide this first: it is the part the rehearsal has to prove.
