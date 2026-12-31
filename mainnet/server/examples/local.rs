//! Everything the mainnet pages need on this computer: a private chain, the real contract, the API, and a few markets with
//! orders that anvil's public test keys really sign. Nothing here is part of the server, and it knows no other chain.
//!
//!   FOUNDRY_PROFILE=arc forge build, then in `mainnet/`:  cargo run -p probex-server --example local
//!
//! The chain is at 127.0.0.1:8545 with the number 31337, the API at 127.0.0.1:8797. Stop it with Ctrl+C.
//!
//! `-- empty` at the end of the command starts an exchange without markets and orders.
//!
//! To try a restart of the server alone, start the chain yourself first, in another window: `anvil --chain-id 31337`. It is
//! then left running, and the next start finds the same exchange and markets there. The orders are gone, and so are markets that
//! were added by a request: this example keeps them in memory. The real server keeps them in Postgres.

#[path = "../tests/common/net.rs"]
mod net;

use std::net::SocketAddr;
use std::sync::atomic::Ordering;

use alloy::primitives::{Address, B256, U256, address};
use net::{ADMIN, Net, OPERATOR, PROPOSER, USER, creation_code, sign, who};
use probex_core::{LAUNCH_FEE_BPS, LOT, Order, domain, market_id, order_digest};
use probex_server::api::App;
use probex_server::chain::Chain;
use probex_server::seed::{Entry, MarketFile, load};
use probex_server::{EvmChain, MemoryStore, Service, Settings};
use serde::{Deserialize, Serialize};
use serde_json::json;

const CHAIN: u64 = 31_337;
/// Where USDC is on Arc, so the pages find it at the same place.
const USDC: Address = address!("0x3600000000000000000000000000000000000000");
/// Test wallets with USDC and no permission yet, for trying the pages by hand.
const VISITORS: std::ops::Range<usize> = USER..USER + 2;
/// Test wallets whose orders are in the sample.
const TRADERS: std::ops::Range<usize> = USER + 2..USER + 4;
/// Where a fresh private chain puts the exchange. The website has the same address in `src/lib/exchange/local.ts`.
const EXCHANGE: Address = address!("0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512");
const HOUR: u64 = 3_600;

#[derive(Deserialize)]
struct Sample {
    markets: Vec<SampleMarket>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SampleMarket {
    category: String,
    question: String,
    rule: String,
    if_unclear: String,
    source_name: String,
    source_url: String,
    ends_in_hours: u64,
    orders: Vec<SampleOrder>,
}
#[derive(Clone, Deserialize)]
struct SampleOrder {
    user: usize,
    buy: bool,
    yes: bool,
    cents: u8,
    tokens: u128,
}

impl SampleMarket {
    fn entry(&self, now: u64) -> Entry {
        let close = now + self.ends_in_hours * HOUR;
        Entry {
            category: self.category.clone(),
            question: self.question.clone(),
            rule: self.rule.clone(),
            if_unclear: self.if_unclear.clone(),
            source_name: self.source_name.clone(),
            source_url: self.source_url.clone(),
            trading_ends: close,
            close_time: close,
            cancel_time: close + 122 * HOUR,
            dispute_window: 24 * HOUR,
            bond: 50_000_000,
        }
    }
}

/// What an earlier start put on a chain that still runs.
#[derive(Deserialize, Serialize)]
struct Made {
    exchange: Address,
    first_block: u64,
    /// A private chain gives the same addresses every time, so the hash of that block says which chain it was.
    block_hash: B256,
    entries: Vec<Entry>,
}

fn notes() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../target/local-chain.json")
}

async fn hash_of(net: &Net, block: u64) -> Option<B256> {
    let found = net.raw("eth_getBlockByNumber", json!([format!("{block:#x}"), false])).await;
    serde_json::from_value(found["hash"].clone()).ok()
}

/// The exchange and the markets of an earlier start, if this is the chain it was on.
async fn made_before(net: &Net) -> Option<Made> {
    let made: Made = serde_json::from_str(&std::fs::read_to_string(notes()).ok()?).ok()?;
    (hash_of(net, made.first_block).await == Some(made.block_hash)).then_some(made)
}

#[tokio::main]
async fn main() {
    if std::env::var("EXCHANGE_OUT").is_err() {
        eprintln!("Set EXCHANGE_OUT to the absolute path of the out folder of forge build.");
        std::process::exit(1);
    }
    let mut sample: Sample = serde_json::from_str(include_str!("../../local/sample.json")).expect("the sample can be read");
    if std::env::args().any(|a| a == "empty") {
        sample.markets.clear();
    }
    let net = match Net::running(8_545, CHAIN).await {
        Some(net) => net,
        None => Net::start(8_545, CHAIN).await,
    };
    let before = made_before(&net).await;
    let again = before.is_some();
    let made = match before {
        Some(made) => made,
        None => make(&net, &sample).await,
    };
    let exchange = made.exchange;
    if exchange != EXCHANGE {
        eprintln!("The exchange is at {exchange}, and the website expects it at {EXCHANGE}. Start again with a fresh chain.");
        std::process::exit(1);
    }
    net.first_block.store(made.first_block, Ordering::Relaxed);

    let chain = EvmChain::start(net.config(exchange, OPERATOR)).await.expect("starts");
    let now = chain.now().await.expect("answers");
    let store = MemoryStore::default();
    // The proposer of this chain can add and hide markets, see `mainnet/README.md`.
    let settings = Settings { market_requests: true, ..Settings::new(CHAIN, exchange, made.first_block) };
    load(&store, MarketFile { markets: made.entries.clone() }, now).await.expect("the sample markets are right");
    let app = App::start(Service::new(store, chain, settings, 1), USDC);

    let mut salt = 0u64;
    for (entry, sample) in made.entries.into_iter().zip(&sample.markets).filter(|_| !again) {
        let ends = entry.trading_ends;
        let id = market_id(&entry.build(now).expect("it was right a moment ago").0);
        for o in &sample.orders {
            salt += 1;
            place(&app.service, exchange, id, ends, o, salt).await;
            app.service.work().await.expect("matches on the private chain");
        }
    }

    let listen: SocketAddr = ([127, 0, 0, 1], 8_797).into();
    let listener = tokio::net::TcpListener::bind(listen).await.expect("port 8797 is free");
    if again {
        println!("the exchange of an earlier start is on this chain: its history is read, its waiting orders are gone");
    }
    println!("ready: chain 31337 at http://127.0.0.1:8545, API at http://{listen}/v1/markets");
    println!("exchange {exchange}, proposer {}", who(PROPOSER));
    println!("wallets with 1,000 test USDC and no permission yet: {} {}", who(USER), who(USER + 1));
    axum::serve(listener, app.router().into_make_service_with_connect_info::<SocketAddr>()).await.expect("serves");
}

/// The test USDC, the exchange, and markets that start now.
async fn make(net: &Net, sample: &Sample) -> Made {
    // The test USDC is moved to the address of the real one.
    let usdc = net.send(ADMIN, None, creation_code("ExchangeBase.t.sol", "TestUsdc")).await;
    let code = net.raw("eth_getCode", json!([usdc, "latest"])).await;
    net.raw("anvil_setCode", json!([USDC, code])).await;
    let exchange = net.deploy_exchange(USDC, TRADERS).await;
    let first_block = net.first_block.load(Ordering::Relaxed);
    for i in VISITORS {
        let mint = net::Calls::mintCall { to: who(i), amount: U256::from(1_000_000_000u64) };
        net.send(ADMIN, Some(USDC), alloy::sol_types::SolCall::abi_encode(&mint)).await;
    }
    let newest = net.raw("eth_getBlockByNumber", json!(["latest", false])).await;
    let now: U256 = serde_json::from_value(newest["timestamp"].clone()).expect("a time");
    let made = Made {
        exchange,
        first_block,
        block_hash: hash_of(net, first_block).await.expect("it is there"),
        entries: sample.markets.iter().map(|m| m.entry(now.to())).collect(),
    };
    std::fs::write(notes(), serde_json::to_string(&made).expect("JSON")).expect("the target folder can be written");
    made
}

async fn place(service: &Service<MemoryStore, EvmChain>, exchange: Address, market: B256, ends: u64, o: &SampleOrder, salt: u64) {
    let trader = TRADERS.start + o.user;
    let order = Order {
        wallet: who(trader),
        marketId: market,
        buy: o.buy,
        yes: o.yes,
        priceCents: o.cents,
        amount: o.tokens * 100 * LOT,
        maxFeeBps: LAUNCH_FEE_BPS,
        expiry: ends,
        epoch: 0,
        salt: U256::from(salt),
    };
    let signature = sign(trader, order_digest(&order, &domain(CHAIN, exchange)));
    service.place(order, signature).await.expect("a sample order is accepted");
}
