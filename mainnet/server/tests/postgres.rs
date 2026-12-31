//! What can go wrong between this server and its database, with a real Postgres on this computer.
//!
//!   EXCHANGE_TEST_DATABASE=postgres://probex_test@127.0.0.1:55433/postgres cargo test -p probex-server --test postgres -- --ignored

mod common;
#[path = "common/wire.rs"]
mod wire;

use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::{Duration, Instant};

use alloy::primitives::{Address, B256};
use common::stores::{PLACE, TABLES, client, new_schema, new_tables, open, test_database};
use common::terms;
use probex_core::market_id;
use probex_server::postgres::{OpenError, VERSION};
use probex_server::store::Added;
use probex_server::{PgStore, Store, StoreError};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

async fn why(url: &str) -> OpenError {
    PgStore::open(url, PLACE.0, PLACE.1).await.err().expect("refused")
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn it_starts_only_with_the_right_tables_and_makes_none() {
    let url = new_schema().await;
    assert_eq!(why(&url).await, OpenError::NoTables);
    let db = client(&url).await;
    let count = "select count(*) from pg_class where relnamespace = current_schema()::regnamespace";
    assert_eq!(db.query_one(count, &[]).await.expect("answers").get::<_, i64>(0), 0);
    db.batch_execute(TABLES).await.expect("made");
    open(&url).await;
    assert!(db.batch_execute(TABLES).await.is_err(), "the file changes nothing the second time");
    db.batch_execute("rollback").await.expect("ends it");
    open(&url).await;
    db.batch_execute(&format!("update exchange_about set version = {}", VERSION + 1)).await.expect("changed");
    assert_eq!(why(&url).await, OpenError::Version(VERSION + 1));
    db.batch_execute(&format!("update exchange_about set version = {VERSION}; drop table exchange_history"))
        .await
        .expect("changed");
    assert_eq!(why(&url).await, OpenError::NoTables);
    db.batch_execute("delete from exchange_about").await.expect("changed");
    assert_eq!(why(&url).await, OpenError::NoTables);
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_database_belongs_to_one_exchange_on_one_chain() {
    let url = new_tables().await;
    // Two servers of the same exchange may start together.
    let (a, b) = tokio::join!(open(&url), open(&url));
    assert_eq!((a.pending().await, b.pending().await), (Ok(None), Ok(None)));
    for (chain, exchange) in [(PLACE.0 + 1, PLACE.1), (PLACE.0, Address::repeat_byte(1))] {
        assert_eq!(PgStore::open(&url, chain, exchange).await.err(), Some(OpenError::OtherExchange));
    }
}

/// These come with a new connection too, not only at the start.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_copy_that_only_reads_or_an_unsafe_database_is_not_used() {
    let url = new_tables().await;
    let s = open(&url).await;
    let with = |setting: &str| url.replace("?options=", &format!("?options=-c{setting}%20"));
    assert_eq!(why(&with("default_transaction_read_only%3Don")).await, OpenError::NotMain);
    assert_eq!(why(&with("synchronous_commit%3Doff")).await, OpenError::Unsafe);
    assert_eq!(why(&with("default_transaction_isolation%3Dserializable")).await, OpenError::Unsafe);
    let db = client(&url).await;
    db.batch_execute("update exchange_about set exchange = decode(repeat('01', 20), 'hex')").await.expect("changed");
    assert_eq!(s.history_next().await, Ok(0), "this connection was checked before");
    cut_all(&url).await;
    assert_eq!(s.history_next().await, Err(StoreError(OpenError::OtherExchange.to_string())));
}

/// What a database does that restarts or falls asleep.
async fn cut_all(url: &str) {
    let name = url.rsplit('=').next().expect("a name").to_owned();
    let db = client(&test_database().expect("set")).await;
    let end = "select count(pg_terminate_backend(pid, 5000)) from pg_stat_activity where application_name = $1";
    db.query_one(end, &[&name]).await.expect("ends them");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs Postgres"]
async fn it_goes_on_after_the_database_closed_every_connection() {
    let url = new_tables().await;
    let s = open(&url).await;
    for round in 0..5u64 {
        // Several connections at once, then none.
        let many: Vec<_> = (0..30)
            .map(|_| {
                tokio::spawn({
                    let s = s.clone();
                    async move { s.pending().await }
                })
            })
            .collect();
        for one in many {
            assert_eq!(one.await.expect("ends"), Ok(None));
        }
        cut_all(&url).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(s.take_turn(round, Duration::from_secs(30)).await, Ok(true));
        s.end_turn(round).await.expect("ends");
    }
    // In the middle of work an error is allowed, but never a wrong answer, and it goes on afterwards.
    let (mut done, mut failed) = (0u64, 0);
    let market = terms();
    let started = Instant::now();
    let cutter = tokio::spawn({
        let url = url.clone();
        async move {
            for _ in 0..8 {
                cut_all(&url).await;
            }
        }
    });
    while !cutter.is_finished() || done < 20 {
        assert!(started.elapsed() < Duration::from_secs(60));
        let m = probex_core::Market { termsHash: B256::from(alloy::primitives::U256::from(done)), ..market.clone() };
        match s.add_market(market_id(&m), m, None).await {
            Ok(Added::New | Added::AlreadyThere) => done += 1,
            Ok(Added::Hidden) => panic!("nobody hid it"),
            Err(_) => failed += 1,
        }
    }
    cutter.await.expect("ends");
    assert_eq!(s.all_markets().await.expect("answers").len() as u64, done, "{failed} failed");
}

/// Between the server and the database. It can lose answers, or keep silent.
struct Between {
    url: String,
    mode: Arc<AtomicU8>,
}
const PASS: u8 = 0;
/// The next answer never arrives and the connection ends, but the database did it.
const LOSE: u8 = 1;
const SILENT: u8 = 2;

impl Between {
    async fn new(url: &str) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("a free port");
        let port = listener.local_addr().expect("has one").port();
        let mode = Arc::new(AtomicU8::new(PASS));
        let (real, rest) = url.split_once('@').and_then(|(_, r)| r.split_once('/')).expect("an address");
        let (real, state) = (real.to_owned(), Arc::clone(&mode));
        tokio::spawn(async move {
            while let Ok((near, _)) = listener.accept().await {
                let far = TcpStream::connect(&real).await.expect("answers");
                let ((mut near_in, mut near_out), (mut far_in, mut far_out)) = (near.into_split(), far.into_split());
                tokio::spawn(async move { tokio::io::copy(&mut near_in, &mut far_out).await });
                let state = Arc::clone(&state);
                tokio::spawn(async move {
                    let mut buf = vec![0; 65_536];
                    while let Ok(n) = far_in.read(&mut buf).await {
                        match state.load(Ordering::SeqCst) {
                            LOSE => {
                                state.store(PASS, Ordering::SeqCst);
                                return;
                            }
                            SILENT => tokio::time::sleep(Duration::from_secs(600)).await,
                            _ if n == 0 || near_out.write_all(&buf[..n]).await.is_err() => return,
                            _ => {}
                        }
                    }
                });
            }
        });
        Self { url: format!("postgres://probex_test@127.0.0.1:{port}/{rest}"), mode }
    }
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn an_answer_that_got_lost_is_an_error_and_never_a_no() {
    let url = new_tables().await;
    let (direct, between) = (open(&url).await, Between::new(&url).await);
    let s = open(&between.url).await;
    assert_eq!(s.take_turn(1, Duration::from_secs(30)).await, Ok(true));
    between.mode.store(LOSE, Ordering::SeqCst);
    assert!(s.end_turn(1).await.is_err());
    assert_eq!(direct.take_turn(2, Duration::from_secs(30)).await, Ok(true), "it happened all the same");
    let market = terms();
    let id = market_id(&market);
    // A question first, so a connection is there and the lost answer is the one to the next statement.
    s.pending().await.expect("answers");
    between.mode.store(LOSE, Ordering::SeqCst);
    assert!(s.add_market(id, market.clone(), None).await.is_err());
    assert_eq!(s.add_market(id, market.clone(), None).await, Ok(Added::AlreadyThere));
    between.mode.store(LOSE, Ordering::SeqCst);
    assert!(s.market(id).await.is_err());
    assert_eq!(s.market(id).await, Ok(Some(market)));
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_silent_database_is_given_up_after_a_moment() {
    let url = new_tables().await;
    let between = Between::new(&url).await;
    let s = open(&between.url).await;
    between.mode.store(SILENT, Ordering::SeqCst);
    let since = Instant::now();
    let all = (0..20)
        .map(|_| {
            tokio::spawn({
                let s = s.clone();
                async move { s.pending().await }
            })
        })
        .collect::<Vec<_>>();
    for one in all {
        assert_eq!(one.await.expect("ends"), Err(StoreError("no answer in time".into())));
    }
    assert!(since.elapsed() < Duration::from_secs(14), "{:?}", since.elapsed());
    between.mode.store(PASS, Ordering::SeqCst);
    assert_eq!(s.pending().await, Ok(None));
}

/// The first question after a pause finds out that the connections are dead, and all others work at once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs Postgres"]
async fn after_a_pause_the_dead_connections_are_thrown_away_together() {
    let url = new_tables().await;
    let (_, rest) = url.split_once("127.0.0.1:").expect("an address");
    let (port, rest) = rest.split_once('/').expect("a port");
    let wire = wire::Wire::new(port.parse().expect("a number")).await;
    let s = open(&format!("postgres://probex_test@127.0.0.1:{}/{rest}", wire.port)).await;
    let many = async || {
        let all: Vec<_> = (0..40)
            .map(|_| {
                tokio::spawn({
                    let s = s.clone();
                    async move { s.events().await }
                })
            })
            .collect();
        for one in all {
            assert_eq!(one.await.expect("ends"), Ok(Vec::new()));
        }
    };
    many().await;
    assert!(wire.made() > 4, "{}", wire.made());
    // By its own clock they were used a moment ago.
    wire.cut();
    let since = Instant::now();
    s.now().await.expect("answers");
    many().await;
    assert!(since.elapsed() < Duration::from_secs(4), "{:?}", since.elapsed());
}

/// A request that is given up, because the visitor left, leaves no connection behind that is in the middle of something.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs Postgres"]
async fn a_request_that_is_given_up_spoils_nothing() {
    let s = open(&new_tables().await).await;
    for n in 0..200u64 {
        let _given_up = tokio::time::timeout(Duration::from_micros(n * 20), s.wallet_version(Address::ZERO)).await;
        assert_eq!(s.pending().await, Ok(None));
    }
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_changed_order_or_market_or_a_note_nobody_understands_is_an_error() {
    let url = new_tables().await;
    let (s, db) = (open(&url).await, client(&url).await);
    let market = terms();
    let id = market_id(&market);
    s.add_market(id, market, None).await.expect("stored");
    assert!(db.batch_execute("update exchange_markets set bond = bond + 1").await.is_err(), "the database refuses it");
    db.batch_execute("alter table exchange_markets disable trigger all; update exchange_markets set bond = bond + 1")
        .await
        .expect("ok");
    assert_eq!(s.market(id).await, Err(StoreError("a market in the database is not what was expected".into())));
    assert!(s.markets().await.is_err());
    db.batch_execute("update exchange_sender set pending = '{\"job\": 1}'").await.expect("ok");
    assert!(s.pending().await.is_err());
    db.batch_execute("delete from exchange_sender").await.expect("ok");
    assert!(s.pending().await.is_err(), "no row is no answer");
}

/// The way to a hosted Postgres: encryption, a certificate for the right name, and the password bound to that certificate.
/// EXCHANGE_TEST_CA is the file of the test's own authority; the server has a certificate for "database.example" and lets
/// `tls_user` in with the password "local-test" and with encryption only.
#[tokio::test]
#[ignore = "needs Postgres with TLS"]
async fn a_hosted_database_is_reached_with_encryption_and_only_under_its_own_name() {
    use rustls::pki_types::{CertificateDer, pem::PemObject};
    let file = std::env::var("EXCHANGE_TEST_CA").expect("EXCHANGE_TEST_CA is the certificate of the test authority");
    let mut roots = rustls::RootCertStore::empty();
    roots.add(CertificateDer::from_pem_file(file).expect("a certificate")).expect("good");
    let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
    let tls = rustls::ClientConfig::builder_with_provider(provider).with_safe_default_protocol_versions().expect("good");
    let tls = tls.with_root_certificates(roots).with_no_client_auth();
    let plain = new_tables().await;
    let (address, schema) = plain.split_once('?').expect("has options");
    let schema = schema.rsplit('=').next().expect("a name");
    let port = address.split_once("127.0.0.1:").and_then(|(_, r)| r.split('/').next()).expect("a port");
    let to = |name: &str, more: &str| {
        format!("postgres://tls_user:local-test@{name}:{port}/postgres?hostaddr=127.0.0.1&options=-csearch_path%3D{schema}{more}")
    };
    // As Neon writes it, and with the encryption switched off in the address: it is used all the same.
    for more in ["&sslmode=require&channel_binding=require", "&sslmode=disable", ""] {
        let s = PgStore::open_with(&to("database.example", more), PLACE.0, PLACE.1, tls.clone()).await.expect("opens");
        assert_eq!(s.pending().await, Ok(None));
    }
    let refused = Some(OpenError::NoAnswer(StoreError("error performing TLS handshake".into())));
    let other = PgStore::open_with(&to("other.example", ""), PLACE.0, PLACE.1, tls).await.err();
    assert_eq!(other, refused, "the certificate is for another name");
    assert_eq!(Some(why(&to("database.example", "")).await), refused, "this computer does not know the authority");
}

/// Runs without Postgres: nothing listens there, and the names are made up.
#[tokio::test]
async fn an_error_never_shows_where_the_database_is() {
    for (url, expected) in [
        ("postgres://hidden:hidden@127.0.0.1:1/hidden", None),
        ("postgres://hidden:hidden@hidden.invalid/hidden?sslmode=disable", None),
        ("postgres://hidden:hidden@127.0.0.1:hidden/hidden", Some(OpenError::Invalid)),
        ("hidden", Some(OpenError::Invalid)),
        ("dbname=hidden", Some(OpenError::Invalid)),
    ] {
        let e = why(url).await;
        let text = format!("{e} {e:?}");
        assert!(!text.contains("hidden") && !text.contains("127.0.0.1"), "{text}");
        assert!(expected.is_none_or(|x| x == e), "{text}");
    }
}

/// Another computer is only reached with encryption, whatever the address says. This server pretends to be one without it.
#[tokio::test]
async fn a_server_without_encryption_far_away_gets_no_password() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let port = listener.local_addr().expect("has one").port();
    // The name is not one of this computer, the address behind it is: `hostaddr` does that without asking a name server.
    let url = format!("host=database.example hostaddr=127.0.0.1 port={port} user=u password=hidden dbname=d sslmode=disable");
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.expect("comes");
        let mut first = [0; 8];
        stream.read_exact(&mut first).await.expect("asks");
        stream.write_all(b"N").await.expect("no encryption here");
        let mut more = Vec::new();
        stream.read_to_end(&mut more).await.unwrap_or(0);
        (first, more)
    });
    assert_eq!(why(&url).await, OpenError::NoAnswer(StoreError("error performing TLS handshake".into())));
    let (first, more) = server.await.expect("ends");
    assert_eq!(first, [0, 0, 0, 8, 4, 210, 22, 47], "it asks for encryption");
    assert!(more.is_empty(), "and says nothing without it");
}
