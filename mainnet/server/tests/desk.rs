//! What the owner's console asks for, and the messages of the Support page.

mod common;

use std::net::SocketAddr;

use alloy::primitives::Address;
use alloy::transports::http::reqwest::Client;
use common::{START, Town, user};
use probex_core::{Terms, cost, order_hash};
use probex_server::api::App;
use probex_server::desk::{CopyFrom, copied, fund_orders};
use probex_server::listing::ListError;
use probex_server::support::{MOST_AN_HOUR, NewMessage};
use probex_server::{Placed, Store};
use serde_json::{Value, json};

const USDC: u128 = 1_000_000;

#[test]
fn both_sides_get_the_same_tokens_for_the_money_and_never_more_than_it() {
    let (yes, no, orders) = fund_orders(9_600_000, 50, 4, 10 * USDC).expect("fits");
    assert_eq!((yes, no), (48, 48));
    assert_eq!(orders, vec![(true, 48, 10 * USDC), (false, 48, 10 * USDC)]);
    for usdc in [USDC / 2, 3 * USDC, 7_777_777, 50 * USDC, 180 * USDC] {
        for middle in [3, 20, 50, 77, 97] {
            for gap in [2, 4] {
                let Ok((yes, no, orders)) = fund_orders(usdc, middle, gap, 10 * USDC) else { continue };
                assert!(yes + no < 100, "a wallet must never meet itself");
                let side = |s: bool| orders.iter().filter(|o| o.0 == s).map(|o| o.2).sum::<u128>();
                assert_eq!(side(true), side(false));
                let paid: u128 = orders.iter().map(|o| cost(o.2, o.1)).sum();
                assert!(paid <= usdc && usdc - paid < 20_000, "{usdc} {middle} {gap}: {paid}");
                for (_, cents, amount) in &orders {
                    assert!((USDC / 10..=10 * USDC).contains(&cost(*amount, *cents)) && amount % 10_000 == 0);
                }
            }
        }
    }
}

#[test]
fn a_plan_that_cannot_work_says_why() {
    let why = |usdc, middle, gap| fund_orders(usdc, middle, gap, 10 * USDC).expect_err("refused");
    assert_eq!(why(10 * USDC, 50, 3), "bad_gap");
    assert_eq!(why(10 * USDC, 50, 0), "bad_gap");
    assert_eq!(why(10 * USDC, 50, 22), "bad_gap");
    assert_eq!(why(10 * USDC, 2, 4), "bad_price");
    assert_eq!(why(10 * USDC, 98, 4), "bad_price");
    assert_eq!(why(10 * USDC, 0, 2), "bad_price");
    assert_eq!(why(10 * USDC, 255, 2), "bad_price");
    assert_eq!(why(200_000, 50, 4), "fund_too_small");
    assert_eq!(why(0, 50, 4), "fund_too_small");
    assert_eq!(why(1_000_000 * USDC, 50, 4), "too_many_orders");
    assert_eq!(why(u128::MAX, 50, 4), "bad_amount");
    assert_eq!(fund_orders(10 * USDC, 50, 4, 0), Err("order_limit"));
}

#[tokio::test]
async fn only_the_proposer_gets_a_plan_and_the_server_takes_its_orders() {
    let mut t = Town::new().await;
    t.words(words()).await;
    let me = t.order(0, true, true, 50, 100).wallet;
    let id = t.order(0, true, true, 50, 100).marketId;
    let s = t.server(1);
    assert_eq!(s.fund_plan(me, id, 4 * USDC, 50, 4).await, Err(ListError::NotProposer));
    t.chain.lock().proposer = Some(me);
    let plan = s.fund_plan(me, id, 4 * USDC, 50, 4).await.expect("a plan");
    assert_eq!((plan.yes_cents, plan.no_cents, plan.orders.len()), (48, 48, 2));
    let mut needed = 0u128;
    for o in &plan.orders {
        let hundredths = o.amount.parse::<u128>().expect("a number") / 10_000;
        let order = t.order(0, true, o.yes, o.price_cents, hundredths);
        assert_eq!(t.server(1).place(order.clone(), t.sign(0, &order)).await, Ok(Placed::Accepted(order_hash(&order))));
        needed += 1;
    }
    assert_eq!(needed, 2);
    // The server counts the same amount of USDC for them as the plan said.
    let view = t.server(1).wallet_view(me, id).await.expect("answers");
    assert_eq!((view.needed, view.open_orders), (plan.need, 2));
    // They wait for others and never for each other.
    t.server(1).work().await.expect("works");
    assert_eq!(t.tokens(0), (0, 0));
    assert!(matches!(
        s.fund_plan(me, alloy::primitives::B256::ZERO, 4 * USDC, 50, 4).await,
        Err(ListError::Bad("unknown_market"))
    ));
}

fn words() -> Terms {
    Terms {
        category: "economics".into(),
        question: "Will it rain?".into(),
        rule: "YES if it rains.".into(),
        if_unclear: "It is cancelled.".into(),
        source_name: "The office".into(),
        source_url: "https://weather.example".into(),
    }
}

fn from() -> CopyFrom {
    CopyFrom {
        category: "SPORTS".into(),
        question: " Will A\n beat B? ".into(),
        rule: "YES if A wins.\r\nNO otherwise.".into(),
        if_unclear: "It is cancelled.".into(),
        source_name: "The league".into(),
        source_url: "https://league.example/a ".into(),
        trading_ends: Some(START + 3_599),
        close_time: START + 7_201,
    }
}

#[test]
fn a_market_of_the_test_network_follows_the_rules_of_this_one() {
    let c = copied(from(), START);
    assert!(c.ready && !c.ended && c.missing.is_empty());
    let m = &c.market;
    assert_eq!((m.category.as_str(), m.question.as_str()), ("sports", "Will A beat B?"));
    assert_eq!((m.rule.as_str(), m.source_url.as_str()), ("YES if A wins. NO otherwise.", "https://league.example/a"));
    assert!(m.trading_ends <= START + 3_599 && m.trading_ends > START + 3_539 && m.trading_ends.is_multiple_of(60));
    assert!(m.close_time >= START + 7_201 && m.close_time < START + 7_261 && m.close_time.is_multiple_of(60));
    assert_eq!((m.cancel_time - m.close_time, m.dispute_window, m.bond.as_str()), (10 * 86_400, 86_400, "50000000"));
}

#[test]
fn what_is_missing_or_over_is_said_and_never_made_up() {
    assert_eq!(copied(CopyFrom { category: "FOOTBALL".into(), ..from() }, START).market.category, "sports");
    assert!(!copied(CopyFrom { category: "weather".into(), ..from() }, START).ready);
    let c = copied(CopyFrom { source_name: String::new(), if_unclear: " ".into(), ..from() }, START);
    assert_eq!((c.ready, c.missing), (false, vec!["ifUnclear", "sourceName"]));
    let c = copied(from(), START + 3_600);
    assert!(c.ended && !c.ready);
    // Without its own end, trading goes on until the close, and never after it.
    let c = copied(CopyFrom { trading_ends: None, ..from() }, START);
    assert!(c.market.trading_ends <= START + 7_201 && c.market.trading_ends > START + 7_141);
}

#[tokio::test]
async fn the_activity_has_every_wallet_order_and_both_sides_of_a_match() {
    let mut t = Town::new().await;
    for (who, yes, cents) in [(0, true, 60), (1, false, 40), (2, true, 10)] {
        let o = t.order(who, true, yes, cents, 400);
        // The last one is too small a buy, so it gets more tokens.
        let o = if who == 2 { t.order(who, true, yes, cents, 2_000) } else { o };
        t.server(0).place(o.clone(), t.sign(who, &o)).await.expect("placed");
        t.server(0).work().await.expect("works");
    }
    let s = t.server(1);
    s.read_history().await.expect("reads");
    let a = s.activity().await.expect("answers");
    assert!(a.all_orders && a.all_events && a.known);
    assert_eq!((a.wallets.len(), a.orders.len(), a.lines.len()), (3, 3, 2));
    assert_eq!((a.orders[0].state, a.orders[1].state, a.orders[2].state), ("waiting", "done", "done"));
    let w = a.wallets.iter().find(|w| w.wallet == a.orders[1].wallet).expect("is there");
    // The newer order paid 1.60 for 4 NO, and the fee.
    assert_eq!((w.orders, w.waiting, w.matches, w.bought.as_str(), w.sold.as_str()), (1, 0, 1, "1600000", "0"));
    assert_ne!(w.fees, "0");
    assert!(a.lines.iter().all(|l| l.kind == "matched" && l.wallet.is_some() && l.wallet != l.other));
}

fn message(text: &str) -> NewMessage {
    NewMessage { kind: "problem".into(), network: "mainnet".into(), message: text.into(), ..NewMessage::default() }
}

#[test]
fn a_message_is_cleaned_and_a_bad_one_is_refused() {
    let m = NewMessage {
        contact: " @a\n b ".into(),
        wallet: format!("0x{}", "AB".repeat(20)),
        ..message("  first line\r\nsecond\u{7} line ")
    };
    let m = m.checked().expect("good");
    assert_eq!((m.message.as_str(), m.contact.as_str()), ("first line\nsecond line", "@a b"));
    assert_eq!(m.wallet, format!("0x{}", "ab".repeat(20)));
    let why = |m: NewMessage| m.checked().expect_err("refused");
    assert_eq!(why(message("too short")), "message_too_short");
    assert_eq!(why(message(&"x".repeat(4_001))), "message_too_long");
    assert_eq!(why(NewMessage { kind: "spam".into(), ..message("long enough") }), "bad_kind");
    assert_eq!(why(NewMessage { network: "other".into(), ..message("long enough") }), "bad_kind");
    assert_eq!(why(NewMessage { wallet: "0x12".into(), ..message("long enough") }), "bad_wallet");
    assert_eq!(why(NewMessage { link: "x".repeat(501), ..message("long enough") }), "message_too_long");
}

#[tokio::test]
async fn messages_are_kept_shown_marked_and_limited() {
    let t = Town::new().await;
    let store = &t.store;
    assert!(store.add_message(message("the first one")).await.expect("answers"));
    assert!(store.add_message(message("it's \"two\"; drop table")).await.expect("answers"));
    let all = store.messages(10).await.expect("answers");
    assert_eq!(all.iter().map(|m| m.message.as_str()).collect::<Vec<_>>(), ["it's \"two\"; drop table", "the first one"]);
    assert!(all.iter().all(|m| !m.done && m.at > 1_600_000_000));
    assert!(store.mark_message(all[1].id, true).await.expect("answers"));
    assert!(!store.mark_message(9_999, true).await.expect("answers"));
    assert!(store.messages(10).await.expect("answers")[1].done);
    assert_eq!(store.messages(1).await.expect("answers").len(), 1);
    // Pressed twice: the visitor hears that it is kept, and it is there once.
    assert!(store.add_message(message("the first one")).await.expect("answers"));
    assert_eq!(store.messages(10).await.expect("answers").len(), 2);
    for n in 2..MOST_AN_HOUR {
        assert!(store.add_message(message(&format!("one of many: {n}"))).await.expect("answers"));
    }
    assert!(!store.add_message(message("one too many")).await.expect("answers"));
}

#[tokio::test]
async fn the_paths_answer_in_json_and_refuse_what_they_do_not_know() {
    let mut t = Town::new().await;
    let id = t.order(0, true, true, 50, 100).marketId;
    let app = App::start(t.server(1), Address::ZERO);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("a free port");
    let url = format!("http://{}", listener.local_addr().expect("has one"));
    let service = app.router().into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async move { axum::serve(listener, service).await });
    let http = Client::new();
    let post = async |path: &str, body: Value| {
        let r = http.post(format!("{url}{path}")).body(body.to_string()).send().await.expect("answers");
        let status = r.status().as_u16();
        (status, serde_json::from_str::<Value>(&r.text().await.expect("text")).expect("JSON"))
    };
    let get = async |path: &str| {
        let r = http.get(format!("{url}{path}")).send().await.expect("answers");
        serde_json::from_str::<Value>(&r.text().await.expect("text")).expect("JSON")
    };
    let fund = json!({ "wallet": user(3).address(), "market": id, "usdc": "4000000", "yesCents": 50, "gap": 4 });
    assert_eq!(post("/v1/desk/fund", fund).await, (403, json!({ "error": "not_proposer" })));
    assert_eq!(post("/v1/desk/fund", json!({})).await.0, 400);
    let copy = json!({ "category": "crypto", "question": "Q?", "closeTime": START + 9_000 });
    let (status, body) = post("/v1/desk/copy", copy).await;
    assert_eq!((status, &body["ready"], &body["missing"][0]), (200, &json!(false), &json!("rule")));
    assert_eq!(get("/v1/desk/activity").await["orders"], json!([]));
    let good = json!({ "kind": "idea", "network": "testnet", "message": "More markets, please" });
    assert_eq!(post("/v1/support", good).await, (201, json!({ "kept": true })));
    let short = json!({ "kind": "idea", "network": "testnet", "message": "x" });
    assert_eq!(post("/v1/support", short).await, (422, json!({ "error": "message_too_short" })));
    let all = get("/v1/support").await;
    assert_eq!(all["messages"][0]["message"], "More markets, please");
    let path = format!("/v1/support/{}", all["messages"][0]["id"]);
    assert_eq!(post(&path, json!({ "done": true })).await.0, 200);
    assert_eq!(get("/v1/support").await["messages"][0]["done"], true);
    assert_eq!(post("/v1/support/77", json!({ "done": true })).await.0, 404);
}
