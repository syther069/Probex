//! Everything the mainnet pages need on this computer: a private chain, the real contract, the API, and a few markets with
//! orders that anvil's public test keys really sign. Nothing here is part of the server, and it knows no other chain.
//!
//!   FOUNDRY_PROFILE=arc forge build, then in `mainnet/`:  cargo run -p probex-server --example local
//!
//! The chain is at 127.0.0.1:8545 with the number 31337, the API at 127.0.0.1:8797. Stop it with Ctrl+C.

#[path = "../tests/common/net.rs"]
mod net;

use std::net::SocketAddr;

use alloy::primitives::{Address, B256, U256, address};
use net::{ADMIN, Net, OPERATOR, PROPOSER, USER, creation_code, sign, who};
use probex_core::{LAUNCH_FEE_BPS, LOT, Order, domain, market_id, order_digest};
use probex_server::api::App;
use probex_server::chain::Chain;
use probex_server::seed::{Entry, MarketFile, load};
use probex_server::{EvmChain, MemoryStore, Service, Settings};
use serde::Deserialize;
use serde_json::json;

const CHAIN: u64 = 31_337;
/// Where USDC is on Arc, so the pages find it at the same place.
const USDC: Address = address!("0x3600000000000000000000000000000000000000");
/// Test wallets with USDC and no permission yet, for trying the pages by hand.
const VISITORS: std::ops::Range<usize> = USER..USER + 2;
/// Test wallets whose orders are in the sample.
const TRADERS: std::ops::Range<usize> = USER + 2..USER + 4;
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

#[tokio::main]
async fn main() {
    if std::env::var("EXCHANGE_OUT").is_err() {
        eprintln!("Set EXCHANGE_OUT to the absolute path of the out folder of forge build.");
        std::process::exit(1);
    }
    let sample: Sample = serde_json::from_str(include_str!("../../local/sample.json")).expect("the sample can be read");
    let net = Net::start(8_545, CHAIN).await;

    // The test USDC, moved to the address of the real one.
    let made = net.send(ADMIN, None, creation_code("ExchangeBase.t.sol", "TestUsdc")).await;
    let code = net.raw("eth_getCode", json!([made, "latest"])).await;
    net.raw("anvil_setCode", json!([USDC, code])).await;
    let exchange = net.deploy_exchange(USDC, TRADERS).await;
    for i in VISITORS {
        let mint = net::Calls::mintCall { to: who(i), amount: U256::from(1_000_000_000u64) };
        net.send(ADMIN, Some(USDC), alloy::sol_types::SolCall::abi_encode(&mint)).await;
    }

    let chain = EvmChain::start(net.config(exchange, OPERATOR)).await.expect("starts");
    let now = chain.now().await.expect("answers");
    let store = MemoryStore::default();
    let entries: Vec<Entry> = sample.markets.iter().map(|m| m.entry(now)).collect();
    load(&store, MarketFile { markets: entries.clone() }, now).await.expect("the sample markets are right");
    let app = App::start(Service::new(store, chain, Settings::new(CHAIN, exchange), 1), USDC);

    let mut salt = 0u64;
    for (entry, sample) in entries.into_iter().zip(&sample.markets) {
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
    println!("ready: chain 31337 at http://127.0.0.1:8545, API at http://{listen}/v1/markets");
    println!("exchange {exchange}, proposer {}", who(PROPOSER));
    println!("wallets with 1,000 test USDC and no permission yet: {} {}", who(USER), who(USER + 1));
    axum::serve(listener, app.router().into_make_service_with_connect_info::<SocketAddr>()).await.expect("serves");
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
