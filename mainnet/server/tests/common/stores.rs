//! The two stores behind one type, so the same test can run on both, and stores that go wrong on purpose.
#![allow(dead_code)]

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use alloy::primitives::{Address, B256};
use probex_core::{Market, Terms};
use probex_server::history::Event;
use probex_server::store::{Added, Inserted, Pending, Record, StoreError};
use probex_server::{Closed, MemoryStore, PgStore, Store};
use tokio::sync::Notify;

type Answer<T> = Result<T, StoreError>;

pub const TABLES: &str = include_str!("../../migrations/001_orders.sql");
pub const PLACE: (u64, Address) = (31_337, Address::repeat_byte(0xE5));

#[derive(Clone)]
pub enum AnyStore {
    Memory(MemoryStore),
    Postgres(PgStore),
}

/// The throwaway Postgres on this computer, from EXCHANGE_TEST_DATABASE. Never another one.
pub fn test_database() -> Option<String> {
    let url = std::env::var("EXCHANGE_TEST_DATABASE").ok()?;
    let config: tokio_postgres::Config = url.parse().expect("EXCHANGE_TEST_DATABASE is an address");
    let here = |h: &tokio_postgres::config::Host| matches!(h, tokio_postgres::config::Host::Tcp(h) if h == "127.0.0.1");
    assert!(config.get_hosts().iter().all(here) && !config.get_hosts().is_empty(), "tests only use a Postgres at 127.0.0.1");
    assert!(config.get_hostaddrs().is_empty() && !url.contains('?'), "a plain address, please");
    Some(url)
}

pub async fn client(url: &str) -> tokio_postgres::Client {
    let (client, connection) = tokio_postgres::connect(url, tokio_postgres::NoTls).await.expect("the test Postgres answers");
    tokio::spawn(connection);
    client
}

/// An empty schema of its own in the test database, and the address that leads there.
pub async fn new_schema() -> String {
    static COUNT: AtomicU32 = AtomicU32::new(0);
    let url = test_database().expect("EXCHANGE_TEST_DATABASE is the address of a throwaway Postgres on this computer");
    let since = std::time::UNIX_EPOCH.elapsed().expect("a time").as_nanos();
    let name = format!("t{}_{since}_{}", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed));
    client(&url).await.batch_execute(&format!("create schema {name}")).await.expect("made");
    format!("{url}?options=-csearch_path%3D{name}&application_name={name}")
}

/// The same with the tables.
pub async fn new_tables() -> String {
    let url = new_schema().await;
    client(&url).await.batch_execute(TABLES).await.expect("the tables are made");
    url
}

pub async fn open(url: &str) -> PgStore {
    PgStore::open(url, PLACE.0, PLACE.1).await.expect("opens")
}

/// An empty store: Postgres when EXCHANGE_TEST_DATABASE is set, otherwise in memory.
pub async fn new_store() -> AnyStore {
    match test_database() {
        Some(_) => AnyStore::Postgres(open(&new_tables().await).await),
        None => AnyStore::Memory(MemoryStore::default()),
    }
}

/// Hands every method of `Store` to another macro, after `set_pending`, which one of the stores below has in its own way.
macro_rules! every_method {
    ($make:ident, $($set_pending:item)?) => {
        $make! {
            [$($set_pending)?]
        add_market(id: B256, market: Market, terms: Option<Terms>) -> Added,
        hide_market(who: u64, id: B256) -> bool,
        market(id: B256) -> Option<Market>,
        terms(id: B256) -> Option<Terms>,
        all_markets() -> Vec<(B256, Market)>,
        markets() -> Vec<(B256, Market)>,
        finish_market(id: B256) -> (),
        wallet_version(wallet: Address) -> u64,
        insert(record: Record, version: u64) -> Inserted,
        order(hash: B256) -> Option<Record>,
        open_orders(market: B256) -> Vec<Record>,
        wallet_orders(wallet: Address, since: u64) -> Vec<Record>,
        traders(market: B256) -> Vec<Address>,
        update(hash: B256, filled: u128, closed: Option<Closed>) -> (),
        history_next() -> u64,
        add_events(from: u64, to: u64, events: Vec<Event>) -> bool,
        events() -> Vec<Event>,
        market_events(market: B256) -> Vec<Event>,
        wallet_events(wallet: Address) -> Vec<Event>,
        take_turn(who: u64, time: Duration) -> bool,
        end_turn(who: u64) -> (),
        pending() -> Option<Pending>,
        }
    };
}

macro_rules! either {
    ([$set_pending:item] $($name:ident($($arg:ident: $kind:ty),*) -> $out:ty,)*) => {
        impl Store for AnyStore {
            $set_pending
            $(async fn $name(&self, $($arg: $kind),*) -> Answer<$out> {
                match self {
                    Self::Memory(s) => s.$name($($arg),*).await,
                    Self::Postgres(s) => s.$name($($arg),*).await,
                }
            })*
        }
    };
}
every_method!(
    either,
    async fn set_pending(&self, who: u64, pending: Option<Pending>) -> Answer<bool> {
        match self {
            Self::Memory(s) => s.set_pending(who, pending).await,
            Self::Postgres(s) => s.set_pending(who, pending).await,
        }
    }
);

/// The store a test can switch off.
pub struct Moody(pub AnyStore, pub Arc<AtomicBool>);

impl Moody {
    fn there(&self) -> Answer<&AnyStore> {
        if self.1.load(Ordering::Relaxed) { Err(StoreError("switched off".into())) } else { Ok(&self.0) }
    }
}

/// A program that is killed: the store and the chain it uses share one, and at the chosen step nothing goes on any more.
#[derive(Clone, Default)]
pub struct Life(Arc<(Mutex<Steps>, Notify)>);

#[derive(Default)]
struct Steps {
    done: u32,
    /// The number of the last step, and whether it still happens. Its answer never arrives.
    last: Option<(u32, bool)>,
}

impl Life {
    pub fn until(step: u32, happens: bool) -> Self {
        let life = Self::default();
        life.0.0.lock().expect("lock").last = Some((step, happens));
        life
    }
    pub fn steps(&self) -> u32 {
        self.0.0.lock().expect("lock").done
    }
    /// Runs `work` until it ends or the program is killed in the middle of it.
    pub async fn live<T>(&self, work: impl Future<Output = T>) -> Option<T> {
        tokio::select! { out = work => Some(out), () = self.0.1.notified() => None }
    }
    pub async fn step<T>(&self, what: impl Future<Output = T>) -> T {
        let (now, last) = {
            let mut steps = self.0.0.lock().expect("lock");
            steps.done += 1;
            (steps.done, steps.last)
        };
        match last {
            Some((at, false)) if at == now => self.die().await,
            Some((at, true)) if at == now => {
                what.await;
                self.die().await
            }
            _ => what.await,
        }
    }
    async fn die<T>(&self) -> T {
        self.0.1.notify_one();
        std::future::pending().await
    }
}

/// The store as a program sees it that is killed at some step.
pub struct Mortal<S>(pub S, pub Life);

macro_rules! wrapped {
    ([$set_pending:item] $($name:ident($($arg:ident: $kind:ty),*) -> $out:ty,)*) => {
        impl<S: Store> Store for Mortal<S> {
            $set_pending
            $(async fn $name(&self, $($arg: $kind),*) -> Answer<$out> {
                self.1.step(self.0.$name($($arg),*)).await
            })*
        }
    };
}
every_method!(
    wrapped,
    async fn set_pending(&self, who: u64, pending: Option<Pending>) -> Answer<bool> {
        self.1.step(self.0.set_pending(who, pending)).await
    }
);

/// The list as a slow server sees it: right after it stored a match that is not released, another server has the turn.
pub struct LosesTurn(pub AnyStore);

macro_rules! loses_turn {
    ([$set_pending:item] $($name:ident($($arg:ident: $kind:ty),*) -> $out:ty,)*) => {
        impl Store for LosesTurn {
            $set_pending
            $(async fn $name(&self, $($arg: $kind),*) -> Answer<$out> {
                self.0.$name($($arg),*).await
            })*
        }
    };
}
every_method!(
    loses_turn,
    async fn set_pending(&self, who: u64, pending: Option<Pending>) -> Answer<bool> {
        let lost = pending.as_ref().is_some_and(|p| !p.released);
        let stored = self.0.set_pending(who, pending).await?;
        if lost {
            self.0.end_turn(who).await?;
            assert!(self.0.take_turn(9, Duration::from_secs(5)).await?);
        }
        Ok(stored)
    }
);

macro_rules! moody {
    ([$set_pending:item] $($name:ident($($arg:ident: $kind:ty),*) -> $out:ty,)*) => {
        impl Store for Moody {
            $set_pending
            $(async fn $name(&self, $($arg: $kind),*) -> Answer<$out> {
                self.there()?.$name($($arg),*).await
            })*
        }
    };
}
every_method!(
    moody,
    async fn set_pending(&self, who: u64, pending: Option<Pending>) -> Answer<bool> {
        self.there()?.set_pending(who, pending).await
    }
);
