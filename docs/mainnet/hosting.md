# Where the exchange server runs

The Rust server in `mainnet/` must run all the time, answer the website over HTTPS, and go on working after an answer was sent:
a match is written down first, sent to Arc, and looked at again until Arc has confirmed it. It needs one secret, the key of the
operator wallet, and one Postgres database.

Prices and rules below are from the official pages, read on 30 December 2026, in US dollars without tax.

| | Fits? | Per month |
|---|---|---|
| **[Render](https://render.com/pricing), web service, 512 MB** | **Yes.** Always on, HTTPS, fixed price, settings in one file, no automatic deployment if we say so | **7** |
| [Railway](https://railway.com/pricing), Hobby | Yes. Always on. Billed by use: 5 includes 5 of use, more use costs more | 5 or more |
| [Fly.io](https://fly.io/pricing), 512 MB | Yes, when stopping by itself is switched off. Run from a command line, which is more work for one person | about 4.40 |
| [Vercel container](https://vercel.com/docs/functions/runtimes/container) | No. It stops after 5 minutes without visitors, and [is paused](https://vercel.com/docs/functions/usage-and-pricing) when the last request ends, so a match could stay half sent until the next visitor | |
| [Vercel daemon](https://vercel.com/docs/daemons) | Not as it is. It runs all the time but [cannot be reached from outside](https://vercel.com/docs/daemons/limits), so the server would have to be split in two. Still a beta | about 7.75 for 1 GB, on top of a Pro plan |

**Chosen for the plan: Render, in Virginia.** The website's functions run in the same area. Railway would do as well.

## The database

| | Fits? | Per month |
|---|---|---|
| **[Neon](https://neon.com/pricing), a project of its own** | **Yes.** The server asks for a certificate that can be checked, which Neon has, and Probex uses Neon already. The server was tried with an ordinary Postgres 17, not yet with Neon | **0 for the trial.** Then the Launch plan: about 0.027 for each hour it is awake at the smallest size, so at most about 20 if it never sleeps |
| [Render Postgres](https://render.com/docs/postgresql-creating-connecting.md), 256 MB | Not yet. Inside Render it uses a certificate nobody can check, and the server refuses that | 6 |

The free Neon plan can go back 6 hours, the Launch plan up to 7 days. That is why Launch comes before the public opening.

## What was found while checking

- Render checks whether a web service is alive every few seconds. That check must be the plain one (is the port open), which is
  the default. `/v1/health` reads Arc and the database each time, so as a check it would keep the database awake all month.
- A new version starts beside the old one, and the old one gets the signal to stop about 60 seconds later. For that minute two
  servers run. The database lets only one of them send at a time (`exchange_sender`), so this is safe only with the Postgres
  store. **Never run the server with orders in memory on a host.**
- Stopping in the middle of a match loses nothing with the Postgres store: the signed transaction is stored before it is sent, and
  the next server looks it up on Arc. The tests of the server cover this. Nothing was tried on Render yet: not the container, not the settings file.
- How much memory the server needs was not measured. 512 MB is much for a program of this kind; Render shows it.
- Render's own proxy stands in front of the server, so the server sees one address for all callers. Its limits per address then
  count everybody together. The site must therefore show a secret of its own, and the server must refuse everyone else. See
  [private-trial.md](private-trial.md).
