//! The store in Postgres. The tables are in `migrations/001_orders.sql`; this server never makes or changes one.
//!
//! Every method is one statement, so it happens completely or not at all and no lock waits for the network. When no clear answer
//! comes, the connection is thrown away and the caller gets an error: the change may have happened or not, and nothing is tried
//! again here. No error has a text of the database or the driver in it, because those can name the address.

use std::net::IpAddr;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use alloy::primitives::{Address, B256, U256, hex};
use probex_core::{Market, Order, Refusal, Terms, market_id, order_hash};
use rustls::ClientConfig;
use rustls_platform_verifier::BuilderVerifierExt;
use serde::Serialize;
use tokio::sync::Semaphore;
use tokio_postgres::config::{Host, SslMode};
use tokio_postgres::types::{FromSql, ToSql, Type};
use tokio_postgres::{Client, Config, Row};
use tokio_postgres_rustls::MakeRustlsConnect;

use crate::chain::Outcome;
use crate::clock::Clock;
use crate::history::{Event, Match, What};
use crate::store::{Added, Closed, Inserted, Pending, Record, Store, StoreError};
use crate::support::{MOST_AN_HOUR, Message, NewMessage, SAME_FOR};

/// The number in `exchange_about` this server works with.
pub const VERSION: i32 = 1;
const TABLES: [&str; 8] = [
    "exchange_events",
    "exchange_history",
    "exchange_line",
    "exchange_markets",
    "exchange_orders",
    "exchange_sender",
    "exchange_wallets",
    "exchange_about",
];

/// Connections of one server. Every method needs one for a moment.
const CONNECTIONS: usize = 10;
/// Everything together: waiting for a connection, making one, and the answer.
const ANSWER_WITHIN: Duration = Duration::from_secs(10);
const CONNECT_WITHIN: Duration = Duration::from_secs(5);
const CHECK_WITHIN: Duration = Duration::from_secs(2);
/// A connection that was not used for this long is asked whether it still works. A database that sleeps closes them.
const TRUSTED_FOR: Duration = Duration::from_secs(1);

type Answer<T> = Result<T, StoreError>;
type Params<'a> = &'a [(&'a (dyn ToSql + Sync), Type)];

/// Why a server does not start with this database, or does not use a connection. Never says where the database is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum OpenError {
    /// The setting is no address of a Postgres database.
    Invalid,
    NoTables,
    /// The tables are of another version.
    Version(i32),
    /// Another exchange, or the same address on another chain, uses this database.
    OtherExchange,
    /// It only reads: a copy, which can be behind.
    NotMain,
    /// It may lose what it said was stored, or shows every statement an old state.
    Unsafe,
    NoAnswer(StoreError),
}

impl std::fmt::Display for OpenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Invalid => f.write_str("EXCHANGE_DATABASE_URL is not the address of a Postgres database"),
            Self::NoTables => f.write_str("the tables are not in the database: see server/migrations"),
            Self::Version(found) => write!(f, "the tables have version {found}, and this server needs {VERSION}"),
            Self::OtherExchange => f.write_str("the database belongs to another exchange"),
            Self::NotMain => f.write_str("this is a copy of the database that cannot be written"),
            Self::Unsafe => {
                f.write_str("the database must have synchronous_commit on and the isolation level \"read committed\"")
            }
            Self::NoAnswer(e) => e.fmt(f),
        }
    }
}
impl std::error::Error for OpenError {}

impl From<StoreError> for OpenError {
    fn from(e: StoreError) -> Self {
        Self::NoAnswer(e)
    }
}

/// Only the kind of trouble: the code Postgres gives every error, or the driver's fixed words for its own.
fn unclear(e: &tokio_postgres::Error) -> StoreError {
    StoreError(e.code().map_or_else(|| e.to_string(), |code| format!("error {} from the database", code.code())))
}

fn odd(what: &str) -> StoreError {
    StoreError(format!("{what} in the database is not what was expected"))
}

/// Copies share the connections.
#[derive(Clone)]
pub struct PgStore(Arc<Inner>);

struct Inner {
    config: Config,
    tls: MakeRustlsConnect,
    chain_id: u64,
    exchange: Address,
    /// Connections nobody uses now, with the time of the last answer.
    idle: Mutex<Vec<(Client, Instant)>>,
    places: Semaphore,
    clock: Clock,
}

/// Only this computer may be reached without encryption.
fn is_local(config: &Config) -> bool {
    let hosts = config.get_hosts().iter().all(|h| match h {
        Host::Tcp(name) => name == "localhost" || name.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()),
        #[cfg(unix)]
        Host::Unix(_) => true,
    });
    hosts && config.get_hostaddrs().iter().all(IpAddr::is_loopback)
}

/// The certificates this computer trusts, as for the Arc node.
fn trusted() -> Result<ClientConfig, rustls::Error> {
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let builder = ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions()?;
    Ok(builder.with_platform_verifier()?.with_no_client_auth())
}

impl PgStore {
    /// Checks the database and connects this exchange with it. Changes nothing except the note whose database it is, once.
    pub async fn open(url: &str, chain_id: u64, exchange: Address) -> Result<Self, OpenError> {
        Self::open_with(url, chain_id, exchange, trusted().map_err(|_| StoreError("no certificates".to_owned()))?).await
    }

    /// The same with other trusted certificates, so the encryption can be tried without a public one.
    pub async fn open_with(url: &str, chain_id: u64, exchange: Address, tls: ClientConfig) -> Result<Self, OpenError> {
        let mut config: Config = url.parse().map_err(|_| OpenError::Invalid)?;
        if config.get_hosts().is_empty() {
            return Err(OpenError::Invalid);
        }
        if !is_local(&config) {
            config.ssl_mode(SslMode::Require);
        } else if config.get_ssl_mode() == SslMode::Prefer {
            config.ssl_mode(SslMode::Disable);
        }
        config.connect_timeout(CONNECT_WITHIN);
        config.keepalives_idle(Duration::from_secs(30));
        let store = Self(Arc::new(Inner {
            config,
            tls: MakeRustlsConnect::new(tls),
            chain_id,
            exchange,
            idle: Mutex::default(),
            places: Semaphore::new(CONNECTIONS),
            clock: Clock::default(),
        }));
        in_time(store.claim()).await?;
        Ok(store)
    }

    async fn claim(&self) -> Result<(), OpenError> {
        let client = self.connect().await?;
        self.check(&client, true).await?;
        let missing = "select count(*) from unnest($1::text[]) as t (name) where to_regclass(t.name) is null";
        let names: &[&str] = &TABLES;
        let row = client.query_typed_one(missing, &[(&names, Type::TEXT_ARRAY)]).await.map_err(|e| unclear(&e))?;
        if get::<i64>(&row, 0)? != 0 {
            return Err(OpenError::NoTables);
        }
        let mine = "update exchange_about set chain_id = $1::text::numeric, exchange = $2 where chain_id is null";
        let params: Params = &[(&self.0.chain_id.to_string(), Type::TEXT), (&self.0.exchange.as_slice(), Type::BYTEA)];
        client.execute_typed(mine, params).await.map_err(|e| unclear(&e))?;
        self.check(&client, false).await?;
        self.keep(client);
        Ok(())
    }

    async fn connect(&self) -> Answer<Client> {
        let connected = self.0.config.connect(self.0.tls.clone()).await;
        let (client, connection) = connected.map_err(|e| unclear(&e))?;
        // It ends with the client. What goes wrong is also the answer to the statement that waits.
        tokio::spawn(async move { connection.await.unwrap_or(()) });
        Ok(client)
    }

    /// Every new connection goes through this: the address can lead to another database than a minute ago.
    async fn check(&self, client: &Client, may_be_new: bool) -> Result<(), OpenError> {
        let sql = "select version, chain_id::text, exchange,
            pg_is_in_recovery() or current_setting('transaction_read_only') = 'on',
            current_setting('synchronous_commit') <> 'off' and current_setting('transaction_isolation') = 'read committed'
            from exchange_about";
        let row = client.query_typed_opt(sql, &[]).await.map_err(|e| match e.code().map(|c| c.code()) {
            // No such table, or a table without these columns.
            Some("42P01" | "42703") => OpenError::NoTables,
            _ => unclear(&e).into(),
        })?;
        let row = row.ok_or(OpenError::NoTables)?;
        if get::<bool>(&row, 3)? {
            return Err(OpenError::NotMain);
        }
        if !get::<bool>(&row, 4)? {
            return Err(OpenError::Unsafe);
        }
        let version = get(&row, 0)?;
        if version != VERSION {
            return Err(OpenError::Version(version));
        }
        let (chain, exchange) = (get::<Option<String>>(&row, 1)?, get::<Option<&[u8]>>(&row, 2)?);
        let mine = chain == Some(self.0.chain_id.to_string()) && exchange == Some(self.0.exchange.as_slice());
        if mine || (may_be_new && chain.is_none()) { Ok(()) } else { Err(OpenError::OtherExchange) }
    }

    async fn client(&self) -> Answer<Client> {
        loop {
            let found = self.0.idle.lock().unwrap_or_else(PoisonError::into_inner).pop();
            let Some((client, used)) = found else { break };
            if client.is_closed() {
                continue;
            }
            if used.elapsed() < TRUSTED_FOR {
                return Ok(client);
            }
            if tokio::time::timeout(CHECK_WITHIN, client.check_connection()).await.is_ok_and(|r| r.is_ok()) {
                return Ok(client);
            }
            self.drop_idle();
        }
        self.new_client().await
    }

    /// The others were made and left at the same time, so they are no better.
    fn drop_idle(&self) {
        self.0.idle.lock().unwrap_or_else(PoisonError::into_inner).clear();
    }

    async fn new_client(&self) -> Answer<Client> {
        let store_error = |e| match e {
            OpenError::NoAnswer(e) => e,
            other => StoreError(other.to_string()),
        };
        let client = self.connect().await?;
        self.check(&client, false).await.map_err(store_error)?;
        Ok(client)
    }

    fn keep(&self, client: Client) {
        self.0.idle.lock().unwrap_or_else(PoisonError::into_inner).push((client, Instant::now()));
    }

    /// One statement. A connection is used again only after a clear answer; also a request that is given up takes it along.
    async fn ask(&self, sql: &str, params: Params<'_>) -> Answer<Vec<Row>> {
        in_time(async {
            let _place = self.0.places.acquire().await.map_err(|_| StoreError("closed".to_owned()))?;
            let client = self.client().await?;
            let rows = client.query_typed(sql, params).await.map_err(|e| unclear(&e))?;
            self.keep(client);
            Ok(rows)
        })
        .await
    }

    /// For a statement that answers with exactly one value.
    async fn value<T: for<'a> FromSql<'a>>(&self, sql: &str, params: Params<'_>) -> Answer<T> {
        match &self.ask(sql, params).await?[..] {
            [row] => get(row, 0),
            _ => Err(odd("an answer")),
        }
    }

    async fn records(&self, which: &str, params: Params<'_>) -> Answer<Vec<Record>> {
        let sql = format!(
            "select hash, seq, wallet, market_id, buy, yes, price_cents, amount::text, max_fee_bps, expiry::text, epoch::text,
                salt::text, signature, placed_at, filled::text, closed
             from exchange_orders where {which} order by seq"
        );
        self.ask(&sql, params).await?.iter().map(record).collect()
    }

    async fn some_markets(&self, which: &str, params: Params<'_>) -> Answer<Vec<(B256, Market)>> {
        let sql = format!(
            "select id, terms_hash, trading_ends::text, close_time::text, cancel_time::text, dispute_window::text, bond::text,
                fee_bps
             from exchange_markets where not hidden and {which} order by added"
        );
        self.ask(&sql, params).await?.iter().map(market).collect()
    }

    async fn some_events(&self, which: &str, params: Params<'_>) -> Answer<Vec<Event>> {
        let sql = format!(
            "select block, log_index, at, tx, kind, market_id, wallet, taker, maker_order, taker_order, maker_buys, maker_yes,
                taker_buys, taker_yes, cents, amount::text, fee::text, outcome, yes::text, no::text, usdc::text
             from exchange_events where {which} order by block, log_index"
        );
        self.ask(&sql, params).await?.iter().map(event).collect()
    }
}

async fn in_time<T, E: From<StoreError>>(what: impl Future<Output = Result<T, E>>) -> Result<T, E> {
    match tokio::time::timeout(ANSWER_WITHIN, what).await {
        Ok(result) => result,
        Err(_) => Err(StoreError("no answer in time".to_owned()).into()),
    }
}

// ---------------------------------------------------------------------------------------------------- reading rows

fn get<'a, T: FromSql<'a>>(row: &'a Row, i: usize) -> Answer<T> {
    row.try_get(i).map_err(|_| odd("a value"))
}

/// A number that is larger than the ones of Postgres, as text.
fn number<T: std::str::FromStr>(row: &Row, i: usize) -> Answer<T> {
    get::<&str>(row, i)?.parse().map_err(|_| odd("a number"))
}

fn whole<T: TryFrom<i64>>(row: &Row, i: usize) -> Answer<T> {
    get::<i64>(row, i)?.try_into().map_err(|_| odd("a number"))
}

fn small<T: TryFrom<i32>>(row: &Row, i: usize) -> Answer<T> {
    get::<i32>(row, i)?.try_into().map_err(|_| odd("a number"))
}

fn cents(row: &Row, i: usize) -> Answer<u8> {
    get::<i16>(row, i)?.try_into().map_err(|_| odd("a price"))
}

fn hash(row: &Row, i: usize) -> Answer<B256> {
    B256::try_from(get::<&[u8]>(row, i)?).map_err(|_| odd("a hash"))
}

fn address(row: &Row, i: usize) -> Answer<Address> {
    Address::try_from(get::<&[u8]>(row, i)?).map_err(|_| odd("an address"))
}

/// The id is the hash of the rest, so a market that was changed in the database is noticed here.
fn market(row: &Row) -> Answer<(B256, Market)> {
    let id = hash(row, 0)?;
    let market = Market {
        termsHash: hash(row, 1)?,
        tradingEnds: number(row, 2)?,
        closeTime: number(row, 3)?,
        cancelTime: number(row, 4)?,
        disputeWindow: number(row, 5)?,
        bond: number(row, 6)?,
        feeBps: small(row, 7)?,
    };
    if market_id(&market) == id { Ok((id, market)) } else { Err(odd("a market")) }
}

/// The same for an order.
fn record(row: &Row) -> Answer<Record> {
    let order = Order {
        wallet: address(row, 2)?,
        marketId: hash(row, 3)?,
        buy: get(row, 4)?,
        yes: get(row, 5)?,
        priceCents: cents(row, 6)?,
        amount: number(row, 7)?,
        maxFeeBps: small(row, 8)?,
        expiry: number(row, 9)?,
        epoch: number(row, 10)?,
        salt: number::<U256>(row, 11)?,
    };
    let hash = hash(row, 0)?;
    if order_hash(&order) != hash {
        return Err(odd("an order"));
    }
    Ok(Record {
        order,
        signature: get::<Vec<u8>>(row, 12)?.into(),
        hash,
        seq: whole(row, 1)?,
        placed_at: whole(row, 13)?,
        filled: number(row, 14)?,
        closed: get::<Option<&str>>(row, 15)?.map(closed_from).transpose()?,
    })
}

fn closed_text(why: Closed) -> String {
    match why {
        Closed::Filled => "filled".to_owned(),
        Closed::Cancelled => "cancelled".to_owned(),
        Closed::Expired => "expired".to_owned(),
        Closed::Skipped => "skipped".to_owned(),
        Closed::Refused(r) => format!("refused:{}", r as u8),
    }
}

fn closed_from(text: &str) -> Answer<Closed> {
    Ok(match text {
        "filled" => Closed::Filled,
        "cancelled" => Closed::Cancelled,
        "expired" => Closed::Expired,
        "skipped" => Closed::Skipped,
        other => {
            let number = other.strip_prefix("refused:").and_then(|n| n.parse().ok());
            Closed::Refused(number.and_then(Refusal::from_contract).ok_or_else(|| odd("a reason"))?)
        }
    })
}

fn outcome_text(o: Outcome) -> &'static str {
    match o {
        Outcome::Yes => "yes",
        Outcome::No => "no",
        Outcome::Cancelled => "cancelled",
    }
}

fn outcome(row: &Row, i: usize) -> Answer<Outcome> {
    match get::<&str>(row, i)? {
        "yes" => Ok(Outcome::Yes),
        "no" => Ok(Outcome::No),
        "cancelled" => Ok(Outcome::Cancelled),
        _ => Err(odd("a result")),
    }
}

fn event(row: &Row) -> Answer<Event> {
    let what = match get::<&str>(row, 4)? {
        "matched" => What::Matched(Match {
            market: hash(row, 5)?,
            maker: address(row, 6)?,
            taker: address(row, 7)?,
            maker_order: hash(row, 8)?,
            taker_order: hash(row, 9)?,
            maker_buys: get(row, 10)?,
            maker_yes: get(row, 11)?,
            taker_buys: get(row, 12)?,
            taker_yes: get(row, 13)?,
            cents: cents(row, 14)?,
            amount: number(row, 15)?,
            fee: number(row, 16)?,
        }),
        "merged" => What::Merged { market: hash(row, 5)?, wallet: address(row, 6)?, amount: number(row, 15)? },
        "paid_out" => What::PaidOut {
            market: hash(row, 5)?,
            wallet: address(row, 6)?,
            yes: number(row, 18)?,
            no: number(row, 19)?,
            usdc: number(row, 20)?,
        },
        "held" => What::Held { wallet: address(row, 6)?, usdc: number(row, 20)? },
        "sent" => What::Sent { wallet: address(row, 6)?, usdc: number(row, 20)? },
        "proposed" => What::Proposed { market: hash(row, 5)?, outcome: outcome(row, 17)? },
        "disputed" => What::Disputed { market: hash(row, 5)? },
        "final" => What::Final { market: hash(row, 5)?, outcome: outcome(row, 17)? },
        "bond_lost" => What::BondLost { usdc: number(row, 20)? },
        "fees_sent" => What::FeesSent { usdc: number(row, 20)? },
        _ => return Err(odd("an event")),
    };
    Ok(Event { block: whole(row, 0)?, index: whole(row, 1)?, at: whole(row, 2)?, tx: hash(row, 3)?, what })
}

// ---------------------------------------------------------------------------------------------------- writing

/// One event as JSON, with the names of the columns. Postgres reads the texts as bytes and numbers.
#[derive(Default, Serialize)]
struct Line {
    block: u64,
    log_index: u64,
    at: u64,
    tx: String,
    kind: &'static str,
    market_id: Option<String>,
    wallet: Option<String>,
    taker: Option<String>,
    maker_order: Option<String>,
    taker_order: Option<String>,
    maker_buys: Option<bool>,
    maker_yes: Option<bool>,
    taker_buys: Option<bool>,
    taker_yes: Option<bool>,
    cents: Option<u8>,
    amount: Option<String>,
    fee: Option<String>,
    outcome: Option<&'static str>,
    yes: Option<String>,
    no: Option<String>,
    usdc: Option<String>,
}

const LINE: &str = "block bigint, log_index bigint, at bigint, tx bytea, kind text, market_id bytea, wallet bytea, taker bytea,
    maker_order bytea, taker_order bytea, maker_buys boolean, maker_yes boolean, taker_buys boolean, taker_yes boolean,
    cents smallint, amount numeric, fee numeric, outcome text, yes numeric, no numeric, usdc numeric";

/// `None` for the two events that are not kept.
fn line(e: &Event) -> Option<Line> {
    let bytes = |b: &[u8]| format!("\\x{}", hex::encode(b));
    let id = |id: &B256| Some(bytes(id.as_slice()));
    let who = |a: &Address| Some(bytes(a.as_slice()));
    let sum = |n: &u128| Some(n.to_string());
    let base = Line { block: e.block, log_index: e.index, at: e.at, tx: bytes(e.tx.as_slice()), ..Line::default() };
    Some(match &e.what {
        What::Matched(m) => Line {
            kind: "matched",
            market_id: id(&m.market),
            wallet: who(&m.maker),
            taker: who(&m.taker),
            maker_order: id(&m.maker_order),
            taker_order: id(&m.taker_order),
            maker_buys: Some(m.maker_buys),
            maker_yes: Some(m.maker_yes),
            taker_buys: Some(m.taker_buys),
            taker_yes: Some(m.taker_yes),
            cents: Some(m.cents),
            amount: sum(&m.amount),
            fee: sum(&m.fee),
            ..base
        },
        What::Merged { market, wallet, amount } => {
            Line { kind: "merged", market_id: id(market), wallet: who(wallet), amount: sum(amount), ..base }
        }
        What::PaidOut { market, wallet, yes, no, usdc } => Line {
            kind: "paid_out",
            market_id: id(market),
            wallet: who(wallet),
            yes: sum(yes),
            no: sum(no),
            usdc: sum(usdc),
            ..base
        },
        What::Held { wallet, usdc } => Line { kind: "held", wallet: who(wallet), usdc: sum(usdc), ..base },
        What::Sent { wallet, usdc } => Line { kind: "sent", wallet: who(wallet), usdc: sum(usdc), ..base },
        What::Proposed { market, outcome } => {
            Line { kind: "proposed", market_id: id(market), outcome: Some(outcome_text(*outcome)), ..base }
        }
        What::Disputed { market } => Line { kind: "disputed", market_id: id(market), ..base },
        What::Final { market, outcome } => {
            Line { kind: "final", market_id: id(market), outcome: Some(outcome_text(*outcome)), ..base }
        }
        What::BondLost { usdc } => Line { kind: "bond_lost", usdc: sum(usdc), ..base },
        What::FeesSent { usdc } => Line { kind: "fees_sent", usdc: sum(usdc), ..base },
        What::Cancelled { .. } | What::AllCancelled { .. } => return None,
    })
}

fn fits(n: u64, what: &str) -> Answer<i64> {
    i64::try_from(n).map_err(|_| StoreError(format!("{what} is too large to store")))
}

impl Store for PgStore {
    /// The first question after a pause, and the connections from before it may be dead without a sign. So it does not wait for
    /// one of them long, and when the program stood still it throws the others away.
    async fn now(&self) -> Answer<Duration> {
        let ask = async |client: &Client| {
            let sql = "select (extract(epoch from clock_timestamp()) * 1000000)::bigint";
            let row = client.query_typed_one(sql, &[]).await.map_err(|e| unclear(&e))?;
            whole(&row, 0).map(Duration::from_micros)
        };
        in_time(async {
            let kept = self.0.idle.lock().unwrap_or_else(PoisonError::into_inner).pop();
            if let Some((client, _)) = kept
                && let Ok(Ok(time)) = tokio::time::timeout(CHECK_WITHIN, ask(&client)).await
            {
                if self.0.clock.set(time) {
                    self.drop_idle();
                }
                self.keep(client);
                return Ok(time);
            }
            self.drop_idle();
            let client = self.new_client().await?;
            let time = ask(&client).await?;
            self.0.clock.set(time);
            self.keep(client);
            Ok(time)
        })
        .await
    }

    async fn add_market(&self, id: B256, market: Market, terms: Option<Terms>) -> Answer<Added> {
        let word = |f: fn(&Terms) -> &String| terms.as_ref().map(f);
        let numbers = [market.tradingEnds, market.closeTime, market.cancelTime, market.disputeWindow].map(|n| n.to_string());
        let answer: String = self
            .value(
                "select exchange_add_market($1, $2, $3::text::numeric, $4::text::numeric, $5::text::numeric,
                    $6::text::numeric, $7::text::numeric, $8, $9, $10, $11, $12, $13, $14)",
                &[
                    (&id.as_slice(), Type::BYTEA),
                    (&market.termsHash.as_slice(), Type::BYTEA),
                    (&numbers[0], Type::TEXT),
                    (&numbers[1], Type::TEXT),
                    (&numbers[2], Type::TEXT),
                    (&numbers[3], Type::TEXT),
                    (&market.bond.to_string(), Type::TEXT),
                    (&i32::from(market.feeBps), Type::INT4),
                    (&word(|t| &t.category), Type::TEXT),
                    (&word(|t| &t.question), Type::TEXT),
                    (&word(|t| &t.rule), Type::TEXT),
                    (&word(|t| &t.if_unclear), Type::TEXT),
                    (&word(|t| &t.source_name), Type::TEXT),
                    (&word(|t| &t.source_url), Type::TEXT),
                ],
            )
            .await?;
        match answer.as_str() {
            "new" => Ok(Added::New),
            "there" => Ok(Added::AlreadyThere),
            "hidden" => Ok(Added::Hidden),
            _ => Err(odd("an answer")),
        }
    }

    async fn hide_market(&self, who: u64, id: B256) -> Answer<bool> {
        let params: Params = &[(&who.cast_signed(), Type::INT8), (&id.as_slice(), Type::BYTEA)];
        self.value("select exchange_hide_market($1, $2)", params).await
    }

    async fn market(&self, id: B256) -> Answer<Option<Market>> {
        let found = self.some_markets("id = $1", &[(&id.as_slice(), Type::BYTEA)]).await?;
        Ok(found.into_iter().next().map(|(_, m)| m))
    }

    async fn terms(&self, id: B256) -> Answer<Option<Terms>> {
        let sql = "select category, question, rule, if_unclear, source_name, source_url from exchange_markets
            where id = $1 and not hidden and question is not null";
        let rows = self.ask(sql, &[(&id.as_slice(), Type::BYTEA)]).await?;
        let read = |row: &Row| {
            Ok(Terms {
                category: get(row, 0)?,
                question: get(row, 1)?,
                rule: get(row, 2)?,
                if_unclear: get(row, 3)?,
                source_name: get(row, 4)?,
                source_url: get(row, 5)?,
            })
        };
        rows.first().map(read).transpose()
    }

    async fn all_markets(&self) -> Answer<Vec<(B256, Market)>> {
        self.some_markets("true", &[]).await
    }

    async fn markets(&self) -> Answer<Vec<(B256, Market)>> {
        self.some_markets("not finished", &[]).await
    }

    async fn finish_market(&self, id: B256) -> Answer<()> {
        let sql = "update exchange_markets set finished = true where id = $1 and not finished";
        self.ask(sql, &[(&id.as_slice(), Type::BYTEA)]).await.map(drop)
    }

    async fn wallet_version(&self, wallet: Address) -> Answer<u64> {
        let sql = "select coalesce((select version from exchange_wallets where wallet = $1), 0)";
        let version: i64 = self.value(sql, &[(&wallet.as_slice(), Type::BYTEA)]).await?;
        version.try_into().map_err(|_| odd("a version"))
    }

    async fn insert(&self, r: Record, version: u64) -> Answer<Inserted> {
        let o = &r.order;
        let answer: String = self
            .value(
                "select exchange_place($1, $2, $3, $4, $5, $6, $7, $8::text::numeric, $9, $10::text::numeric,
                    $11::text::numeric, $12::text::numeric, $13, $14, $15::text::numeric, $16)",
                &[
                    (&fits(version, "a version")?, Type::INT8),
                    (&r.hash.as_slice(), Type::BYTEA),
                    (&o.wallet.as_slice(), Type::BYTEA),
                    (&o.marketId.as_slice(), Type::BYTEA),
                    (&o.buy, Type::BOOL),
                    (&o.yes, Type::BOOL),
                    (&i16::from(o.priceCents), Type::INT2),
                    (&o.amount.to_string(), Type::TEXT),
                    (&i32::from(o.maxFeeBps), Type::INT4),
                    (&o.expiry.to_string(), Type::TEXT),
                    (&o.epoch.to_string(), Type::TEXT),
                    (&o.salt.to_string(), Type::TEXT),
                    (&r.signature.as_ref(), Type::BYTEA),
                    (&fits(r.placed_at, "a time")?, Type::INT8),
                    (&r.filled.to_string(), Type::TEXT),
                    (&r.closed.map(closed_text), Type::TEXT),
                ],
            )
            .await?;
        match answer.as_str() {
            "stored" => Ok(Inserted::Stored),
            "there" => Ok(Inserted::AlreadyThere),
            "changed" => Ok(Inserted::WalletChanged),
            "no_market" => Ok(Inserted::NoMarket),
            _ => Err(odd("an answer")),
        }
    }

    async fn order(&self, hash: B256) -> Answer<Option<Record>> {
        Ok(self.records("hash = $1", &[(&hash.as_slice(), Type::BYTEA)]).await?.pop())
    }

    async fn open_orders(&self, market: B256) -> Answer<Vec<Record>> {
        self.records("market_id = $1 and closed is null", &[(&market.as_slice(), Type::BYTEA)]).await
    }

    async fn wallet_orders(&self, wallet: Address, since: u64) -> Answer<Vec<Record>> {
        // No order is placed later than the largest number here, so "since the end of time" stays "only the open ones".
        let since = i64::try_from(since).unwrap_or(i64::MAX);
        let params: Params = &[(&wallet.as_slice(), Type::BYTEA), (&since, Type::INT8)];
        self.records("wallet = $1 and (closed is null or placed_at >= $2)", params).await
    }

    async fn newest_orders(&self, most: usize) -> Answer<Vec<Record>> {
        let most = i64::try_from(most).unwrap_or(i64::MAX);
        let which = "seq in (select seq from exchange_orders order by seq desc limit $1)";
        let mut found = self.records(which, &[(&most, Type::INT8)]).await?;
        found.reverse();
        Ok(found)
    }

    async fn traders(&self, market: B256) -> Answer<Vec<Address>> {
        let sql = "select wallet from exchange_orders where market_id = $1 and filled > 0
            union select wallet from exchange_events where market_id = $1 and kind = 'matched'
            union select taker from exchange_events where market_id = $1 and kind = 'matched' order by 1";
        self.ask(sql, &[(&market.as_slice(), Type::BYTEA)]).await?.iter().map(|row| address(row, 0)).collect()
    }

    async fn update(&self, hash: B256, filled: u128, closed: Option<Closed>) -> Answer<()> {
        let sql = "update exchange_orders set filled = greatest(filled, $2::text::numeric), closed = coalesce(closed, $3)
            where hash = $1";
        let params: Params =
            &[(&hash.as_slice(), Type::BYTEA), (&filled.to_string(), Type::TEXT), (&closed.map(closed_text), Type::TEXT)];
        self.ask(sql, params).await.map(drop)
    }

    async fn close_order(&self, who: u64, hash: B256, why: Closed) -> Answer<bool> {
        // The turn is looked at in the same statement, so nothing can come between.
        let sql = "with mine as (select 1 from exchange_sender where turn_of = $1 and turn_until > clock_timestamp() for update),
             done as (update exchange_orders set closed = $3
                where hash = $2 and closed is null and exists (select 1 from mine) returning 1)
             select exists (select 1 from mine) from (select count(*) from done) as d";
        let params: Params =
            &[(&who.cast_signed(), Type::INT8), (&hash.as_slice(), Type::BYTEA), (&closed_text(why), Type::TEXT)];
        self.value(sql, params).await
    }

    async fn history_next(&self) -> Answer<u64> {
        let next: i64 = self.value("select coalesce((select next_block from exchange_history), 0)", &[]).await?;
        next.try_into().map_err(|_| odd("a block"))
    }

    async fn add_events(&self, from: u64, to: u64, events: Vec<Event>) -> Answer<bool> {
        let lines: Vec<Line> = events.iter().filter_map(line).collect();
        let lines = serde_json::to_string(&lines).map_err(|_| StoreError("an event cannot be written".to_owned()))?;
        // Without a row in `moved` nothing is stored. The two parts happen together, as everything in one statement.
        let sql = format!(
            "with moved as (
                insert into exchange_history as h (next_block) values ($2 + 1)
                  on conflict (only_row) do update set next_block = greatest(h.next_block, excluded.next_block)
                    where h.next_block >= $1 returning 1),
             stored as (
                insert into exchange_events
                  select e.* from jsonb_to_recordset($3::text::jsonb) as e ({LINE}) where exists (select 1 from moved)
                  on conflict (block, log_index) do nothing)
             select exists (select 1 from moved)"
        );
        let (from, to) = (fits(from, "a block")?, fits(to, "a block")?);
        self.value(&sql, &[(&from, Type::INT8), (&to, Type::INT8), (&lines, Type::TEXT)]).await
    }

    async fn events(&self) -> Answer<Vec<Event>> {
        self.some_events("true", &[]).await
    }

    async fn market_events(&self, market: B256) -> Answer<Vec<Event>> {
        let which = "market_id = $1 and kind in ('matched', 'merged', 'paid_out')";
        self.some_events(which, &[(&market.as_slice(), Type::BYTEA)]).await
    }

    async fn wallet_events(&self, wallet: Address) -> Answer<Vec<Event>> {
        self.some_events("wallet = $1 or taker = $1", &[(&wallet.as_slice(), Type::BYTEA)]).await
    }

    async fn add_message(&self, m: NewMessage) -> Answer<bool> {
        let sql = "with same as (select 1 from support_messages where at > now() - make_interval(secs => $8)
              and (kind, network, message, contact, wallet, link) = ($1, $2, $3, $4, $5, $6) limit 1),
            added as (insert into support_messages (kind, network, message, contact, wallet, link)
              select $1, $2, $3, $4, $5, $6 where not exists (select 1 from same)
                and (select count(*) from support_messages where at > now() - interval '1 hour') < $7 returning 1)
            select 1 from same union all select 1 from added";
        let params: Params = &[
            (&m.kind, Type::TEXT),
            (&m.network, Type::TEXT),
            (&m.message, Type::TEXT),
            (&m.contact, Type::TEXT),
            (&m.wallet, Type::TEXT),
            (&m.link, Type::TEXT),
            (&MOST_AN_HOUR, Type::INT8),
            (&(SAME_FOR as f64), Type::FLOAT8),
        ];
        Ok(!self.ask(sql, params).await?.is_empty())
    }

    async fn messages(&self, most: usize) -> Answer<Vec<Message>> {
        let sql = "select id, extract(epoch from at)::bigint, kind, network, message, contact, wallet, link, done
            from support_messages order by id desc limit $1";
        let most = i64::try_from(most).unwrap_or(i64::MAX);
        let message = |row: &Row| {
            Ok(Message {
                id: get(row, 0)?,
                at: get(row, 1)?,
                kind: get(row, 2)?,
                network: get(row, 3)?,
                message: get(row, 4)?,
                contact: get(row, 5)?,
                wallet: get(row, 6)?,
                link: get(row, 7)?,
                done: get(row, 8)?,
            })
        };
        self.ask(sql, &[(&most, Type::INT8)]).await?.iter().map(message).collect()
    }

    async fn mark_message(&self, id: i64, done: bool) -> Answer<bool> {
        let sql = "update support_messages set done = $2 where id = $1 returning 1";
        Ok(!self.ask(sql, &[(&id, Type::INT8), (&done, Type::BOOL)]).await?.is_empty())
    }

    async fn take_turn(&self, who: u64, time: Duration) -> Answer<bool> {
        let sql = "update exchange_sender set turn_of = $1, turn_until = clock_timestamp() + $2 * interval '1 millisecond'
            where turn_until is null or turn_until <= clock_timestamp() returning 1";
        let time = i64::try_from(time.as_millis()).map_err(|_| StoreError("a turn is too long".to_owned()))?;
        Ok(!self.ask(sql, &[(&who.cast_signed(), Type::INT8), (&time, Type::INT8)]).await?.is_empty())
    }

    async fn end_turn(&self, who: u64) -> Answer<()> {
        let sql = "update exchange_sender set turn_of = null, turn_until = null where turn_of = $1";
        self.ask(sql, &[(&who.cast_signed(), Type::INT8)]).await.map(drop)
    }

    async fn pending(&self) -> Answer<Option<Pending>> {
        // Without its row this is an error: "nothing is under way" would be a guess.
        let note: Option<String> = self.value("select pending::text from exchange_sender", &[]).await?;
        note.map(|text| serde_json::from_str(&text).map_err(|_| odd("the transaction under way"))).transpose()
    }

    async fn set_pending(&self, who: u64, pending: Option<Pending>) -> Answer<bool> {
        let note = pending.map(|p| serde_json::to_string(&p)).transpose();
        let note = note.map_err(|_| StoreError("a transaction cannot be written".to_owned()))?;
        let sql = "update exchange_sender set pending = $2::text::jsonb
            where turn_of = $1 and turn_until > clock_timestamp() returning 1";
        Ok(!self.ask(sql, &[(&who.cast_signed(), Type::INT8), (&note, Type::TEXT)]).await?.is_empty())
    }
}
