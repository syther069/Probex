# Database

The site keeps a fast copy of the markets and trades in Postgres. Arc stays the source of truth: the database can be built again from it.

The app uses the [Neon](https://neon.tech) serverless driver, so it needs a Neon database or something that speaks the same protocol. A plain local Postgres does not work with it.

## A new, empty database

Put its address in `.env.local` as `DATABASE_URL`, then try the setup. This changes nothing:

```bash
npm run db:setup -- --network testnet
```

If it succeeds, create the tables:

```bash
npm run db:setup -- --network testnet --apply --yes
```

The script refuses a database that already has tables.

## Fill it with the live testnet markets

Set a `CRON_SECRET` of your own in `.env.local`, start the app, and ask it to read Arc:

```bash
curl -X POST http://localhost:3000/api/cron/index-v2_1?network=testnet -H "Authorization: Bearer YOUR_CRON_SECRET"
```

Each call reads one part of the chain, so run it again until all markets are there and the answer no longer changes. Forecasts and data from X are not on Arc, so those stay empty.

## Change the tables

Add a new file in `migrations/` with the next number. Separate the statements with a line that says `-- statement`. Never edit a migration that has been used. Apply one file to an existing database with `node scripts/apply-migration.mjs`; its header explains the options.
