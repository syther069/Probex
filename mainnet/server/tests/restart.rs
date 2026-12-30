//! A server that stops, with the real contract on a private chain and a real Postgres. Everything stays on this computer.
//!
//!   EXCHANGE_OUT=<absolute path of out/> EXCHANGE_TEST_DATABASE=postgres://probex_test@127.0.0.1:55433/postgres \
//!     cargo test -p probex-server --test restart -- --ignored

use std::sync::atomic::Ordering;
use std::time::Duration;

use alloy::primitives::{Address, B256, Bytes, U256};
use net::{Calls, Net, OPERATOR, USER, sign, who};
use probex_core::{Eip712Domain, LAUNCH_FEE_BPS, LOT, Market, Order, domain, order_digest, order_hash};
use probex_server::chain::{Funds, LimitsNow, MarketNow, MoneyNow, OnChain, Tokens, Trial};
use probex_server::history::{Event, What};
use probex_server::store::Signed;
use probex_server::{Chain, ChainError, Closed, EvmChain, PgStore, Placed, Service, Settings, Store};
use stores::{AnyStore, Life, Mortal, client, new_tables};

#[path = "common/net.rs"]
mod net;
#[path = "common/stores.rs"]
mod stores;

const CHAIN: u64 = 31_337;
/// The port of the private chain. One test at a time has it.
const PORT: u16 = 8_546;
static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct MortalChain(EvmChain, Life);

macro_rules! mortal_chain {
    ($($name:ident($($arg:ident: $kind:ty),*) -> $out:ty,)*) => {
        impl Chain for MortalChain {
            fn operator(&self) -> Address {
                self.0.operator()
            }
            $(async fn $name(&self, $($arg: $kind),*) -> Result<$out, ChainError> {
                self.1.step(self.0.$name($($arg),*)).await
            })*
        }
    };
}
mortal_chain! {
    now() -> u64,
    order(hash: B256, wallet: Address) -> OnChain,
    market(id: B256) -> MarketNow,
    limits() -> LimitsNow,
    tokens(market: B256, wallet: Address) -> Tokens,
    funds(wallet: Address) -> Funds,
    usdc_works() -> bool,
    can_pay(wallet: Address, usdc: u128) -> bool,
    smart_wallet_signed(wallet: Address, digest: B256, signature: &Bytes) -> bool,
    is_proposer(wallet: Address) -> bool,
    try_call(call: &Bytes) -> Trial,
    next_nonce() -> u64,
    sign(call: &Bytes, nonce: u64, above: Option<u128>) -> Signed,
    send(raw: &Bytes) -> (),
    unpaid(wallet: Address) -> u128,
    money() -> MoneyNow,
    head() -> u64,
    events(from: u64, to: u64) -> Vec<Event>,
}

/// The chain, the contract, the database and one market. Every server of it is a program of its own.
struct Place {
    net: Net,
    usdc: Address,
    exchange: Address,
    url: String,
    ends: u64,
    market: B256,
    domain: Eip712Domain,
    salt: u64,
}

impl Place {
    async fn new() -> Self {
        let net = Net::start(PORT, CHAIN).await;
        let (usdc, exchange) = net.deploy().await;
        let url = new_tables().await;
        let mut place =
            Self { net, usdc, exchange, url, ends: 0, market: B256::ZERO, domain: domain(CHAIN, exchange), salt: 0 };
        let s = place.server(1, Life::default()).await;
        place.ends = s.chain.now().await.expect("answers") + 86_400;
        let market = Market {
            termsHash: B256::repeat_byte(1),
            tradingEnds: place.ends,
            closeTime: place.ends,
            cancelTime: place.ends + 6 * 86_400,
            disputeWindow: 86_400,
            bond: 50_000_000,
            feeBps: LAUNCH_FEE_BPS,
        };
        place.market = s.add_market(market).await.expect("stored");
        place
    }

    async fn server(&self, me: u32, life: Life) -> Service<Mortal<AnyStore>, MortalChain> {
        let store = PgStore::open(&self.url, CHAIN, self.exchange).await.expect("opens");
        let chain = EvmChain::start(self.net.config(self.exchange, OPERATOR)).await.expect("starts");
        let mut settings = Settings::new(CHAIN, self.exchange, self.net.first_block.load(Ordering::Relaxed));
        (settings.looks, settings.pause) = (20, Duration::from_millis(50));
        Service::new(Mortal(AnyStore::Postgres(store), life.clone()), MortalChain(chain, life), settings, me)
    }

    fn order(&mut self, user: usize, yes: bool) -> (Order, Bytes) {
        self.salt += 1;
        let o = Order {
            wallet: who(user),
            marketId: self.market,
            buy: true,
            yes,
            priceCents: 50,
            amount: 200 * LOT,
            maxFeeBps: LAUNCH_FEE_BPS,
            expiry: self.ends,
            epoch: 0,
            salt: U256::from(self.salt),
        };
        let signature = sign(user, order_digest(&o, &self.domain));
        (o, signature)
    }

    async fn usdc_of(&self, wallet: Address) -> u64 {
        self.net.call(self.usdc, Calls::balanceOfCall { who: wallet }).await.to()
    }
}

/// The server is stopped before and after every single question it asks the database or Arc, from the arrival of an order to
/// the end of its match. Then another one starts, and the user sends the order again, not knowing what became of it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "needs anvil, the compiled contract and Postgres"]
async fn stopped_at_any_step_a_match_happens_exactly_once() {
    let _one = ONE.lock().await;
    let mut p = Place::new().await;
    let (ann, ben) = (USER, USER + 1);
    let db = client(&p.url).await;
    let healthy = p.server(2, Life::default()).await;
    let (mut dropped_notes, mut found_notes, mut runs) = (0, 0, 0u64);
    for happens in [false, true] {
        for step in 1.. {
            assert!(step < 200, "it never ends");
            runs += 1;
            let (a, a_signed) = p.order(ann, true);
            let (b, b_signed) = p.order(ben, false);
            assert!(matches!(healthy.place(a.clone(), a_signed).await, Ok(Placed::Accepted(_))));
            let nonce = healthy.chain.0.next_nonce().await.expect("answers");
            let money = (p.usdc_of(who(ann)).await, p.usdc_of(who(ben)).await, p.usdc_of(p.exchange).await);

            let life = Life::until(step, happens);
            let first = p.server(100 + step, life.clone()).await;
            let ended = life
                .live(async {
                    first.place(b.clone(), b_signed.clone()).await.expect("accepted");
                    first.work().await.expect("works");
                })
                .await;
            drop(first);

            match healthy.store.0.pending().await.expect("answers") {
                Some(note) if note.released => found_notes += 1,
                Some(_) => dropped_notes += 1,
                None => {}
            }
            // The time of the turn passes.
            db.batch_execute("update exchange_sender set turn_until = clock_timestamp() where turn_until is not null").await.expect("ok");
            let next = p.server(1_000 + step, Life::default()).await;
            next.place(b.clone(), b_signed).await.expect("accepted, now or before");
            next.work().await.expect("works");

            let at = format!("step {step}, {happens}");
            assert_eq!(next.store.0.pending().await, Ok(None), "{at}");
            assert_eq!(next.chain.0.next_nonce().await, Ok(nonce + 1), "{at}: one transaction");
            for o in [&a, &b] {
                let r = next.store.0.order(order_hash(o)).await.expect("answers").expect("no order is lost");
                assert_eq!((r.filled, r.closed), (o.amount, Some(Closed::Filled)), "{at}");
                assert_eq!(next.chain.0.order(r.hash, o.wallet).await.expect("answers").filled, Some(o.amount));
            }
            // Ben was the newer one and paid the fee, once.
            assert_eq!(p.usdc_of(who(ann)).await, money.0 - 1_000_000, "{at}");
            assert_eq!(p.usdc_of(who(ben)).await, money.1 - 1_010_000, "{at}");
            assert_eq!(p.usdc_of(p.exchange).await, money.2 + 2_010_000, "{at}");
            assert!(next.store.0.open_orders(p.market).await.expect("answers").is_empty());
            if ended.is_some() {
                assert!(step > 30, "{step}");
                break;
            }
        }
    }
    // It was really stopped in every state: with nothing written, with a match that was not released, and with one that was.
    assert!(dropped_notes > 4 && found_notes > 8, "{runs} {dropped_notes} {found_notes}");
    healthy.read_history().await.expect("reads");
    let events = healthy.store.0.events().await.expect("answers");
    assert_eq!(events.iter().filter(|e| matches!(e.what, What::Matched(_))).count() as u64, runs);
    println!("{runs} stops, {dropped_notes} with an unreleased match, {found_notes} with a released one");
}
