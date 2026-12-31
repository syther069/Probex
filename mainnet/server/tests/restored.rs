//! Closing every waiting order after the database was put back.

mod common;

use common::{Post, START, Town};
use probex_core::{Market, Order, order_hash};
use probex_server::restored::CloseError;
use probex_server::{Closed, Step, Store};

async fn put(t: &mut Town, who: usize, yes: bool) -> Order {
    let o = t.order(who, true, yes, 50, 200);
    t.server(1).place(o.clone(), t.sign(who, &o)).await.expect("accepted");
    o
}

async fn closed(t: &Town, o: &Order) -> Option<Closed> {
    t.store.order(order_hash(o)).await.expect("answers").expect("is there").closed
}

#[tokio::test]
async fn every_order_from_before_the_moment_is_closed_and_none_from_after_it() {
    let mut t = Town::new().await;
    let first = t.id;
    let (a, b) = (put(&mut t, 0, true).await, put(&mut t, 1, true).await);
    // One that is filled in part keeps what it has.
    t.store.update(order_hash(&b), 1_000_000, None).await.expect("stored");
    let other = Market { termsHash: [2; 32].into(), ..t.market.clone() };
    t.id = t.server(1).add_market(other).await.expect("stored");
    let c = put(&mut t, 2, true).await;
    t.id = first;
    t.chain.lock().now = START + 100;
    let late = put(&mut t, 3, true).await;

    t.chain.lock().paused = true;
    let s = t.server(2);
    assert_eq!(s.close_orders_before(START).await, Ok(0), "placed in that very second is not before it");
    assert_eq!(s.close_orders_before(START + 100).await, Ok(3));
    for o in [&a, &b, &c] {
        assert_eq!(closed(&t, o).await, Some(Closed::Cancelled));
    }
    assert_eq!(t.store.order(order_hash(&b)).await.expect("answers").expect("is there").filled, 1_000_000);
    assert_eq!(closed(&t, &late).await, None);
    // The setting stays there: the next start closes nothing more, and needs no pause.
    t.chain.lock().paused = false;
    assert_eq!(t.server(3).close_orders_before(START + 100).await, Ok(0));
    // Whoever comes now meets the late one only.
    let d = put(&mut t, 0, false).await;
    assert!(matches!(t.server(3).work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
    assert_eq!((closed(&t, &d).await, closed(&t, &late).await), (Some(Closed::Filled), Some(Closed::Filled)));
}

#[tokio::test]
async fn nothing_is_closed_without_the_pause_or_for_a_moment_that_has_not_come() {
    let mut t = Town::new().await;
    let (a, b) = (put(&mut t, 0, true).await, put(&mut t, 1, true).await);
    t.chain.lock().now = START + 10;
    let s = t.server(2);
    assert_eq!(s.close_orders_before(START + 10).await, Err(CloseError::NotPaused(2)));
    t.chain.lock().paused = true;
    assert_eq!(s.close_orders_before(START + 11).await, Err(CloseError::Future { now: START + 10 }));
    // Somebody took milliseconds.
    assert!(matches!(s.close_orders_before(START * 1_000).await, Err(CloseError::Future { .. })));
    t.chain.lock().offline = true;
    assert!(matches!(s.close_orders_before(START + 10).await, Err(CloseError::Arc(_))));
    t.chain.lock().offline = false;
    assert_eq!((closed(&t, &a).await, closed(&t, &b).await), (None, None));
    assert_eq!(s.close_orders_before(START + 10).await, Ok(2));
}

/// The database was put back to the moment in which a match was on its way. Arc has long done it.
#[tokio::test]
async fn a_match_from_before_is_read_back_and_not_sent_again() {
    let mut t = Town::new().await;
    let (a, b) = (put(&mut t, 0, true).await, put(&mut t, 1, false).await);
    t.chain.lock().post = Post::Silent;
    assert!(matches!(t.server(1).work().await.expect("works")[..], [Step::Waiting(_)]));
    t.chain.lock().post = Post::Mined;
    t.chain.mine();
    {
        let mut w = t.chain.lock();
        (w.paused, w.now) = (true, START + 100);
    }
    let s = t.server(2);
    assert_eq!(s.close_orders_before(START + 100).await, Ok(2));
    t.chain.lock().paused = false;
    assert!(matches!(s.work().await.expect("works")[..], [Step::Done(_), Step::Nothing]));
    assert_eq!(t.chain.lock().mined.len(), 1);
    for o in [&a, &b] {
        assert_eq!(t.store.order(order_hash(o)).await.expect("answers").expect("is there").filled, o.amount);
    }
}
