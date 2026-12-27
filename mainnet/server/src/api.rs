//! The JSON the website talks to. An answer never has a text from inside, only a code; a log line neither.
//!
//! Matching and sending is done by one task (`worker`). A request only wakes it, so many requests never do it many times.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use alloy::primitives::{Address, B256, Bytes, U256};
use axum::Router;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, Request, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use probex_core::Order;
use serde::{Deserialize, Serialize};
use tokio::sync::{Notify, Semaphore, watch};

use crate::chain::Chain;
use crate::service::{CancelAnswer, Placed, Reject, Service, Step, WorkError};
use crate::store::Store;
use crate::views::{MarketView, refusal_code};

/// A signature of 8,192 bytes is 16,384 characters.
const MOST_BODY: usize = 24_000;
/// Requests in one minute from one address. The website's own server is one address, so these are for all its visitors.
const READS_A_MINUTE: u32 = 3_000;
const WRITES_A_MINUTE: u32 = 300;
/// Requests that are worked on at once.
const AT_ONCE: usize = 64;
/// How long the answer to a new order waits for its match.
const WAIT_FOR_MATCH: Duration = Duration::from_secs(8);
/// How old the list of markets may be.
const FRESH: Duration = Duration::from_secs(2);
/// A transaction without an answer is looked at again by the worker, this often and with this pause.
const LOOK_AGAIN: (u32, Duration) = (60, Duration::from_secs(2));

pub struct App<S, C> {
    pub service: Service<S, C>,
    usdc: Address,
    wake: Notify,
    /// Runs of the worker: started, finished.
    runs: watch::Sender<(u64, u64)>,
    markets: tokio::sync::Mutex<Option<(Instant, Arc<Vec<MarketView>>)>>,
    callers: Mutex<HashMap<(IpAddr, bool), (Instant, u32)>>,
    room: Semaphore,
}

type Shared<S, C> = State<Arc<App<S, C>>>;

impl<S: Store + 'static, C: Chain + 'static> App<S, C> {
    /// Starts the worker too, which ends with the last `Arc`.
    pub fn start(service: Service<S, C>, usdc: Address) -> Arc<Self> {
        let app = Arc::new(Self {
            service,
            usdc,
            wake: Notify::new(),
            runs: watch::Sender::new((0, 0)),
            markets: tokio::sync::Mutex::new(None),
            callers: Mutex::default(),
            room: Semaphore::new(AT_ONCE),
        });
        tokio::spawn(worker(Arc::clone(&app)));
        app
    }

    pub fn router(self: &Arc<Self>) -> Router {
        Router::new()
            .route("/v1/rules", get(rules::<S, C>))
            .route("/v1/markets", get(markets::<S, C>))
            .route("/v1/markets/{id}", get(market::<S, C>))
            .route("/v1/wallets/{wallet}/orders", get(open_orders::<S, C>))
            .route("/v1/wallets/{wallet}/markets/{id}", get(wallet::<S, C>))
            .route("/v1/orders", post(place::<S, C>))
            .route("/v1/orders/{hash}", get(order::<S, C>))
            .route("/v1/orders/{hash}/cancel", post(cancel::<S, C>))
            .fallback(async || Code::new(StatusCode::NOT_FOUND, "not_found"))
            .method_not_allowed_fallback(async || Code::new(StatusCode::METHOD_NOT_ALLOWED, "not_found"))
            .layer(DefaultBodyLimit::max(MOST_BODY))
            .layer(middleware::from_fn_with_state(Arc::clone(self), limits::<S, C>))
            .with_state(Arc::clone(self))
    }

    /// Wakes the worker without waiting for it.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    /// Wakes the worker and waits until it has looked at everything that is on the list now, or the time is up.
    async fn work_through(&self) {
        let mut runs = self.runs.subscribe();
        let next = runs.borrow().0 + 1;
        self.wake();
        let _late = tokio::time::timeout(WAIT_FOR_MATCH, runs.wait_for(|(_, finished)| *finished >= next)).await;
    }

    fn may_call(&self, who: IpAddr, writes: bool) -> bool {
        let mut callers = self.callers.lock().unwrap_or_else(PoisonError::into_inner);
        let now = Instant::now();
        let minute = Duration::from_secs(60);
        if callers.len() > 10_000 {
            callers.retain(|_, (start, _)| now.duration_since(*start) < minute);
        }
        let entry = callers.entry((who, writes)).or_insert((now, 0));
        if now.duration_since(entry.0) >= minute {
            *entry = (now, 0);
        }
        entry.1 += 1;
        entry.1 <= if writes { WRITES_A_MINUTE } else { READS_A_MINUTE }
    }
}

/// Works whenever it is woken, and goes on by itself while a transaction has no answer yet.
async fn worker<S: Store + 'static, C: Chain + 'static>(app: Arc<App<S, C>>) {
    let app = {
        let weak = Arc::downgrade(&app);
        drop(app);
        weak
    };
    let mut looks = 0;
    loop {
        let Some(app) = app.upgrade() else { return };
        if looks == 0 {
            // Not held while waiting for ever: the program ends when nobody else has it.
            if tokio::time::timeout(Duration::from_secs(5), app.wake.notified()).await.is_err() {
                continue;
            }
        } else {
            let _woken = tokio::time::timeout(LOOK_AGAIN.1, app.wake.notified()).await;
        }
        app.runs.send_modify(|r| r.0 += 1);
        let result = app.service.work().await;
        app.runs.send_modify(|r| r.1 = r.0);
        *app.markets.lock().await = None;
        let waits = match &result {
            Ok(steps) => matches!(steps.last(), Some(Step::Waiting(_) | Step::Busy)),
            Err(e) => {
                eprintln!("work: {}", work_code(e));
                matches!(e, WorkError::Arc(_))
            }
        };
        looks = if waits && looks < LOOK_AGAIN.0 { looks + 1 } else { 0 };
    }
}

// ---------------------------------------------------------------------------------------------------- answers

#[derive(Debug)]
struct Code(StatusCode, &'static str);

impl Code {
    fn new(status: StatusCode, code: &'static str) -> Self {
        Self(status, code)
    }
}

#[derive(Serialize)]
struct ErrorBody {
    error: &'static str,
}

impl IntoResponse for Code {
    fn into_response(self) -> Response {
        json(self.0, &ErrorBody { error: self.1 })
    }
}

fn json<T: Serialize>(status: StatusCode, body: &T) -> Response {
    match serde_json::to_vec(body) {
        Ok(bytes) => (status, [(header::CONTENT_TYPE, "application/json")], bytes).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

fn work_code(e: &WorkError) -> &'static str {
    match e {
        WorkError::Store(_) => "store_unavailable",
        WorkError::Arc(_) => "arc_unavailable",
        WorkError::Refused(_) => "exchange_refuses",
        WorkError::UsdcStopped => "usdc_stopped",
    }
}

impl From<WorkError> for Code {
    fn from(e: WorkError) -> Self {
        Self(StatusCode::SERVICE_UNAVAILABLE, work_code(&e))
    }
}

impl From<Reject> for Code {
    fn from(e: Reject) -> Self {
        let (status, code) = match e {
            Reject::UnknownMarket => (StatusCode::NOT_FOUND, "unknown_market"),
            Reject::TradingEnded => (StatusCode::CONFLICT, "trading_ended"),
            Reject::Paused => (StatusCode::CONFLICT, "paused"),
            Reject::Order(r) => (StatusCode::UNPROCESSABLE_ENTITY, refusal_code(r)),
            Reject::TooSmall => (StatusCode::UNPROCESSABLE_ENTITY, "too_small"),
            Reject::DayLimit => (StatusCode::UNPROCESSABLE_ENTITY, "day_limit"),
            Reject::TooManyOpenOrders => (StatusCode::UNPROCESSABLE_ENTITY, "too_many_orders"),
            Reject::NotEnoughUsdc => (StatusCode::UNPROCESSABLE_ENTITY, "not_enough_usdc"),
            Reject::NotEnoughApproval => (StatusCode::UNPROCESSABLE_ENTITY, "not_enough_approval"),
            Reject::NotEnoughTokens => (StatusCode::UNPROCESSABLE_ENTITY, "not_enough_tokens"),
            Reject::Busy => (StatusCode::SERVICE_UNAVAILABLE, "busy"),
            Reject::Store(_) => (StatusCode::SERVICE_UNAVAILABLE, "store_unavailable"),
            Reject::Arc(_) => (StatusCode::SERVICE_UNAVAILABLE, "arc_unavailable"),
        };
        Self(status, code)
    }
}

const NOT_FOUND: Code = Code(StatusCode::NOT_FOUND, "not_found");
const BAD_REQUEST: Code = Code(StatusCode::BAD_REQUEST, "bad_request");

async fn limits<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>, request: Request, next: Next) -> Response {
    let who = request.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip());
    let writes = !request.method().is_safe();
    let mut response = if who.is_some_and(|ip| !app.may_call(ip, writes)) {
        Code::new(StatusCode::TOO_MANY_REQUESTS, "too_many_requests").into_response()
    } else {
        match app.room.try_acquire() {
            Ok(_place) => next.run(request).await,
            Err(_) => Code::new(StatusCode::SERVICE_UNAVAILABLE, "busy").into_response(),
        }
    };
    // Whatever refused the body before a handler saw it answers in text.
    if response.status() == StatusCode::PAYLOAD_TOO_LARGE {
        response = Code::new(StatusCode::PAYLOAD_TOO_LARGE, "too_long").into_response();
    }
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

// ---------------------------------------------------------------------------------------------------- requests

/// A whole number as text: digits only, so "1e6", "-1", " 1" and "0x1" are refused.
fn whole<'a, D: serde::Deserializer<'a>, T: std::str::FromStr>(d: D) -> Result<T, D::Error> {
    let text = String::deserialize(d)?;
    let good = !text.is_empty() && text.len() <= 78 && text.bytes().all(|b| b.is_ascii_digit());
    good.then(|| text.parse().ok()).flatten().ok_or_else(|| serde::de::Error::custom("a whole number"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OrderBody {
    wallet: Address,
    market_id: B256,
    buy: bool,
    yes: bool,
    price_cents: u8,
    #[serde(deserialize_with = "whole")]
    amount: u128,
    max_fee_bps: u16,
    expiry: u64,
    #[serde(deserialize_with = "whole")]
    epoch: u64,
    #[serde(deserialize_with = "whole")]
    salt: U256,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PlaceBody {
    order: OrderBody,
    signature: Bytes,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CancelBody {
    signature: Bytes,
}

fn read<T: for<'a> Deserialize<'a>>(body: &[u8]) -> Result<T, Code> {
    serde_json::from_slice(body).map_err(|_| BAD_REQUEST)
}
fn id<T: std::str::FromStr>(text: &str) -> Result<T, Code> {
    text.parse().map_err(|_| NOT_FOUND)
}

async fn rules<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>) -> Result<Response, Code> {
    Ok(json(StatusCode::OK, &app.service.rules_view(app.usdc).await?))
}

async fn markets<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>) -> Result<Response, Code> {
    // One request works the list out, the others wait for it.
    let mut kept = app.markets.lock().await;
    let list = match kept.as_ref() {
        Some((at, list)) if at.elapsed() < FRESH => Arc::clone(list),
        _ => {
            let list = Arc::new(app.service.markets_view().await?);
            *kept = Some((Instant::now(), Arc::clone(&list)));
            list
        }
    };
    drop(kept);
    #[derive(Serialize)]
    struct Body<'a> {
        markets: &'a [MarketView],
    }
    Ok(json(StatusCode::OK, &Body { markets: &list }))
}

async fn market<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path(market): Path<String>,
) -> Result<Response, Code> {
    let view = app.service.market_view(id(&market)?).await?.ok_or(NOT_FOUND)?;
    if view.status == "final" && view.locked != "0" {
        // The result is there and somebody is not paid yet.
        app.wake();
    }
    Ok(json(StatusCode::OK, &view))
}

async fn open_orders<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path(wallet): Path<String>,
) -> Result<Response, Code> {
    #[derive(Serialize)]
    struct Body {
        orders: Vec<crate::views::OrderView>,
    }
    Ok(json(StatusCode::OK, &Body { orders: app.service.open_orders_view(id(&wallet)?).await? }))
}

async fn wallet<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path((wallet, market)): Path<(String, String)>,
) -> Result<Response, Code> {
    let market = id(&market)?;
    app.service.store.market(market).await.map_err(WorkError::from)?.ok_or(NOT_FOUND)?;
    Ok(json(StatusCode::OK, &app.service.wallet_view(id(&wallet)?, market).await?))
}

async fn order<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path(hash): Path<String>,
) -> Result<Response, Code> {
    let view = app.service.order_view(id(&hash)?).await?.ok_or(NOT_FOUND)?;
    if matches!(view.state, "matched" | "sent") {
        app.wake();
    }
    Ok(json(StatusCode::OK, &view))
}

async fn place<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    body: axum::body::Bytes,
) -> Result<Response, Code> {
    let PlaceBody { order: o, signature } = read(&body)?;
    let order = Order {
        wallet: o.wallet,
        marketId: o.market_id,
        buy: o.buy,
        yes: o.yes,
        priceCents: o.price_cents,
        amount: o.amount,
        maxFeeBps: o.max_fee_bps,
        expiry: o.expiry,
        epoch: o.epoch,
        salt: o.salt,
    };
    let (status, hash) = match app.service.place(order, signature).await? {
        Placed::Accepted(hash) => (StatusCode::CREATED, hash),
        Placed::AlreadyThere(hash) => (StatusCode::OK, hash),
    };
    app.work_through().await;
    // The order is on the list, whatever comes now. Its hash is enough to ask again.
    #[derive(Serialize)]
    struct Body {
        hash: B256,
        order: Option<crate::views::OrderView>,
    }
    Ok(json(status, &Body { hash, order: app.service.order_view(hash).await.ok().flatten() }))
}

async fn cancel<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path(hash): Path<String>,
    body: axum::body::Bytes,
) -> Result<Response, Code> {
    let hash = id(&hash)?;
    let CancelBody { signature } = read(&body)?;
    let result = match app.service.cancel(hash, &signature).await? {
        CancelAnswer::Cancelled => "cancelled",
        CancelAnswer::MatchUnderWay => "match_under_way",
        CancelAnswer::AlreadyClosed(why) => crate::views::closed_code(why),
        CancelAnswer::Unknown => return Err(NOT_FOUND),
        CancelAnswer::BadSignature => return Err(Code::new(StatusCode::UNPROCESSABLE_ENTITY, "bad_signature")),
    };
    *app.markets.lock().await = None;
    #[derive(Serialize)]
    struct Body {
        result: &'static str,
    }
    Ok(json(StatusCode::OK, &Body { result }))
}
