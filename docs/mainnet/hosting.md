# Where the exchange server runs

**On Vercel, in a project of its own next to the website's** (the owner's decision of 30 December 2026). The database is Neon. Nothing is deployed yet.

The Rust server in `mainnet/` answers the website over HTTPS, sends matches to Arc and looks at them until Arc has confirmed them. It holds one key, the operator's.

## How a server fits that Vercel puts to sleep

Vercel [pauses](https://vercel.com/docs/functions/usage-and-pricing) a server when its last request is answered, and [ends it](https://vercel.com/docs/functions/runtimes/container) after 5 minutes without visitors. A match
half sent would then wait for the next visitor. So the work gets a request of its own:

1. After an order, a cancel, a new market or a result, the website calls `POST /v1/work` in the background. That request stays open until nothing waits any more, at most about 50 seconds.
   While it is open the server is awake. The visitor does not wait for it.
2. Every transaction is written into the database before it is sent. If the server is ended in between, the next request of anybody finds it there and goes on. Nothing is sent twice.
3. Several servers may run at once. The database lets only one of them send.

Nothing runs on a schedule. When nobody visits, nothing happens, and nothing is lost by that.

## What it costs, in US dollars a month

| | Private trial | From the public opening |
|---|---|---|
| Vercel | **0**, the free plan | **20** for Pro, which contains 20 of use. More use costs more |
| Neon, a project of its own | **0** | about 0.027 for each hour the database is awake: at most about 20 |

**Pro before the opening is not a choice.** The free plan is [for personal or non-commercial use](https://vercel.com/legal/terms), and the exchange takes a fee of 1%. That is so for the website too, wherever the server runs.
The paid Neon plan comes at the same time, because the free one can go back only 6 hours.

**The free plan has one limit for the whole account:** [4 hours of computing, 360 GB hours and 1 million requests](https://vercel.com/docs/plans/hobby) a month, website and exchange together. When
it is used up, Vercel [can pause the account](https://vercel.com/docs/functions/usage-and-pricing), and then **theprobex.xyz stops too**. During the trial look at Usage every evening.

## The settings, and the page of Vercel each one comes from

`scripts/deploy/exchange-host.sh` sets all of them, and [step 5 of the runbook](exchange-runbook.md#5-the-server-owner) is the only thing the owner does.

| Setting | How | Value | Page |
|---|---|---|---|
| Git | No connection. The code is sent from the owner's computer, from a commit | So no push ever builds or changes the server, and the code need not be public | [vercel deploy](https://vercel.com/docs/cli/deploy) |
| Container | `mainnet/vercel.json`, `framework` | `container`, built from `mainnet/Dockerfile` | [Container](https://vercel.com/docs/functions/runtimes/container) |
| Region | `mainnet/vercel.json`, `regions` | `iad1`, Washington, near the website's functions and the database | [vercel.json](https://vercel.com/docs/project-configuration/vercel-json#regions) |
| Protection | The project, "(Legacy) Standard Protection" | Every address asks for a Vercel login, except the one of the running version. The newer "Standard Protection" may close that one too | [Deployment Protection](https://vercel.com/docs/deployment-protection) |
| Longest request | Nothing to set | 300 seconds, the standard and the most of the free plan. Pro allows 800, which we do not need | [Duration](https://vercel.com/docs/functions/configuring-functions/duration) |
| Memory | Nothing to set | 2 GB, fixed on the free plan | [Memory](https://vercel.com/docs/functions/configuring-functions/memory) |
| `PORT` | Environment variable | `10000`, the same number as in the Dockerfile | [Container, port](https://vercel.com/docs/functions/runtimes/container#port-resolution) |
| Keys and passwords | Environment variables of type Secret, only for Production. They go in through the input of the command, never as a part of it | Operator key, database, site secret, Arc node | [Config and Secret](https://vercel.com/docs/environment-variables/sensitive-environment-variables) |

The production address is open to the internet. What protects it is the secret between the site and the server: [private-trial.md](private-trial.md).

## The database

A project of its own, made by hand on the [website of Neon](https://console.neon.tech). `vercel integration add neon` would save one page, but it is the worse way here:

- It opens a [second organization](https://neon.com/docs/guides/vercel-managed-integration) at Neon and moves the bill to Vercel.
- It writes the address into a Vercel project under names such as `DATABASE_URL`. Our server reads another name on purpose, and the website uses exactly that one.
- It stores the address so that nobody can read it back. We need it once more, to make the tables and the copies.

## Not known yet

- Containers are a beta at Vercel. Nothing was tried there: not the build, not `vercel.json`, not how fast the server wakes up.
- The script was tried against a stand-in for the Vercel command, with a real database on this computer. Its options were compared with the help of the installed version 65.12.1.
- When Vercel ends a server it gives it [30 seconds](https://vercel.com/docs/functions/runtimes/container#scale-in-behavior). The server ends within 25. That was tried on this computer, not on Vercel.
- Neon with this server: tried only with an ordinary Postgres 17.
- The log is kept for [1 hour on the free plan](https://vercel.com/docs/logs/runtime) and 1 day on Pro. So look at it at once when something is wrong.

## What else was looked at

Render (7 a month), Railway (from 5) and Fly.io (about 4.40) run a server all the time and would also do. They need one more company, account and bill. Prices of 30 December 2026.
