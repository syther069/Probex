//! The JSON the website talks to. An answer never has a text from inside, only a code; a log line neither.
//!
//! Matching and sending is done by one task (`worker`). A request only wakes it, so many requests never do it many times.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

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

use crate::analytics::AnalyticsView;
use crate::chain::Chain;
use crate::config::Secret;
use crate::desk::CopyFrom;
use crate::history::MOST_BLOCKS;
use crate::listing::{ListError, Signature};
use crate::seed::Entry;
use crate::service::{CancelAnswer, Placed, Reject, Service, Step, WorkError};
use crate::store::Store;
use crate::support::{MOST_SHOWN, Message, NewMessage};
use crate::views::{MarketView, OrderView, refusal_code};

/// A signature of 8,192 bytes is 16,384 characters.
const MOST_BODY: usize = 24_000;
/// The longest words of a market, every character written as an escape, and such a signature.
const MOST_MARKET_BODY: usize = 70_000;
/// Requests in one minute from one address. The website's own server is one address, so these are for all its visitors.
const READS_A_MINUTE: u32 = 3_000;
const WRITES_A_MINUTE: u32 = 300;
/// Requests that are worked on at once: this many readers, as many orders, as many cancels, as many visitors of the numbers, who
/// all wait for one reading, and as many who wait for the work to end. None of the five takes a place of another.
const AT_ONCE: usize = 64;
/// How long the answer to a new order waits for its match.
const WAIT_FOR_MATCH: Duration = Duration::from_secs(8);
/// How old the list of markets may be.
const FRESH: Duration = Duration::from_secs(2);
/// The same while Arc does not answer.
const STILL_GOOD: Duration = Duration::from_secs(30);
/// How long a page waits for the newest events.
const WAIT_FOR_HISTORY: Duration = Duration::from_secs(3);
/// The same after a start or a long quiet time, which are usual on a host that ends programs nobody asks. Our site gives up
/// after 12 seconds.
const WAIT_AFTER_QUIET: Duration = Duration::from_secs(6);
const QUIET: Duration = Duration::from_secs(60);
/// But only when no more than this is missing: five questions with their pauses, about seven hours on Arc. Reading more can
/// take minutes, and nobody waits for that.
const FEW_BLOCKS: u64 = 5 * MOST_BLOCKS;
const NUMBERS: &str = "/v1/analytics";
const WORK: &str = "/v1/work";
/// How old the numbers of the Analytics page may be.
const FRESH_ANALYTICS: Duration = Duration::from_secs(5);
/// The same while a part of them is not known. Without it every visitor would start a new reading.
const FRESH_INCOMPLETE: Duration = Duration::from_secs(2);
/// How long the last answer waits for a round of the worker, on a host that pauses the program.
const LET_IT_END: Duration = Duration::from_secs(3);
/// A transaction without an answer is looked at again by the worker, this often and with this pause.
const LOOK_AGAIN: (u32, Duration) = (60, Duration::from_secs(2));
/// When the program is told to end: how long requests may still take, how long they and the worker together, and how long the
/// last question to the store. Vercel waits 30 seconds before it kills it, and even that loses nothing.
const LAST_ANSWERS: Duration = Duration::from_secs(8);
const LAST_WORK: Duration = Duration::from_secs(20);
const LAST_QUESTION: Duration = Duration::from_secs(3);

pub struct App<S, C> {
    pub service: Service<S, C>,
    usdc: Address,
    wake: Notify,
    /// Runs of the worker: started, finished, and what the last one found.
    runs: watch::Sender<(u64, u64, Found)>,
    /// The same for the reader of the history: started, finished, when the last one started, and whether it got to the end.
    read: Notify,
    reads: watch::Sender<(u64, u64, Option<Duration>, bool)>,
    /// This program stood still, so a reading that waits for an answer from before begins again.
    stood: Notify,
    markets: tokio::sync::Mutex<Option<Kept>>,
    /// Goes up when the list of markets is out of date. The worker only counts: it never waits for a page that is worked out.
    changes: AtomicU64,
    analytics: tokio::sync::Mutex<Option<(Duration, Arc<AnalyticsView>)>>,
    callers: Mutex<HashMap<(IpAddr, Kind), (Duration, u32)>>,
    /// Places for each kind of request.
    rooms: [Semaphore; 5],
    /// When there is one, only who knows it gets an answer.
    secret: Option<Secret>,
    /// The program was told to end, and the worker has ended.
    stop: watch::Sender<(bool, bool)>,
}

/// Requests that count and have places apart from the others.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Kind {
    Read,
    Write,
    /// Apart from new orders: whoever floods us with those must never keep anybody from taking an order back.
    Cancel,
    Numbers,
    Work,
}

impl Kind {
    fn of(request: &Request) -> Self {
        match request.uri().path() {
            NUMBERS => Self::Numbers,
            WORK => Self::Work,
            _ if request.method().is_safe() => Self::Read,
            path if path.starts_with("/v1/orders/") && path.ends_with("/cancel") => Self::Cancel,
            _ => Self::Write,
        }
    }

    fn a_minute(self) -> u32 {
        match self {
            Self::Read | Self::Numbers => READS_A_MINUTE,
            Self::Write | Self::Cancel | Self::Work => WRITES_A_MINUTE,
        }
    }
}

/// What a run of the worker found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Found {
    Nothing,
    /// It did something, so there may be more.
    News,
    /// A transaction has no answer yet, another server has the turn, or Arc or the store did not answer.
    Waits,
    /// Somebody has to look at it: trying again changes nothing.
    Stuck,
}

impl Found {
    fn of(result: &Result<Vec<Step>, WorkError>) -> Self {
        match result {
            Err(WorkError::Refused(_) | WorkError::UsdcStopped) => Self::Stuck,
            Err(WorkError::Arc(_) | WorkError::Store(_) | WorkError::TurnLost) => Self::Waits,
            Ok(steps) if matches!(steps.last(), Some(Step::Waiting(_) | Step::Busy)) => Self::Waits,
            Ok(steps) if steps.iter().any(|s| *s != Step::Nothing) => Self::News,
            Ok(_) => Self::Nothing,
        }
    }
}

/// How the program ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    Clean,
    /// The note about a transaction stays in the store. The next server goes on with it.
    UnderWay,
    /// The worker or the store did not answer in time. The next server finds out.
    Unknown,
}

/// The list of markets, when it was made, and `changes` at that time. Every time here is by `Clock`: the one of this computer may
/// stand still with the program.
type Kept = (Duration, u64, Arc<Vec<MarketView>>);
type Shared<S, C> = State<Arc<App<S, C>>>;

impl<S: Store + 'static, C: Chain + 'static> App<S, C> {
    /// Starts the worker and the reader too, which end with the last `Arc`.
    pub fn start(service: Service<S, C>, usdc: Address) -> Arc<Self> {
        Self::start_for(service, usdc, None)
    }

    /// The same, but every request has to show this secret.
    pub fn start_for(service: Service<S, C>, usdc: Address, secret: Option<Secret>) -> Arc<Self> {
        let app = Arc::new(Self {
            service,
            usdc,
            wake: Notify::new(),
            runs: watch::Sender::new((0, 0, Found::Waits)),
            read: Notify::new(),
            reads: watch::Sender::new((0, 0, None, false)),
            stood: Notify::new(),
            markets: tokio::sync::Mutex::new(None),
            changes: AtomicU64::new(0),
            analytics: tokio::sync::Mutex::new(None),
            callers: Mutex::default(),
            rooms: std::array::from_fn(|_| Semaphore::new(AT_ONCE)),
            secret,
            stop: watch::Sender::new((false, false)),
        });
        tokio::spawn(worker(Arc::clone(&app)));
        tokio::spawn(reader(Arc::clone(&app)));
        app.read.notify_one();
        // The program that ran before may have left orders that match, or a transaction under way.
        app.wake.notify_one();
        app
    }

    pub fn router(self: &Arc<Self>) -> Router {
        Router::new()
            .route("/v1/rules", get(rules::<S, C>))
            .route("/v1/health", get(health::<S, C>))
            .route("/v1/markets", get(markets::<S, C>).post(add_market::<S, C>).layer(DefaultBodyLimit::max(MOST_MARKET_BODY)))
            .route("/v1/markets/{id}", get(market::<S, C>))
            .route("/v1/markets/{id}/traders", get(traders::<S, C>))
            .route("/v1/markets/{id}/hide", post(hide_market::<S, C>))
            .route(NUMBERS, get(analytics::<S, C>))
            .route("/v1/wallets/{wallet}/orders", get(open_orders::<S, C>))
            .route("/v1/wallets/{wallet}/portfolio", get(portfolio::<S, C>))
            .route("/v1/wallets/{wallet}/markets/{id}", get(wallet::<S, C>))
            .route("/v1/orders", post(place::<S, C>))
            .route("/v1/orders/{hash}", get(order::<S, C>))
            .route("/v1/orders/{hash}/cancel", post(cancel::<S, C>))
            .route(WORK, post(work::<S, C>))
            .route("/v1/desk/fund", post(fund::<S, C>))
            .route("/v1/desk/copy", post(copy::<S, C>).layer(DefaultBodyLimit::max(MOST_MARKET_BODY)))
            .route("/v1/desk/activity", get(activity::<S, C>))
            .route("/v1/support", get(messages::<S, C>).post(add_message::<S, C>).layer(DefaultBodyLimit::max(MOST_MARKET_BODY)))
            .route("/v1/support/{id}", post(mark_message::<S, C>))
            .fallback(async || Code::new(StatusCode::NOT_FOUND, "not_found"))
            .method_not_allowed_fallback(async || Code::new(StatusCode::METHOD_NOT_ALLOWED, "not_found"))
            .layer(DefaultBodyLimit::max(MOST_BODY))
            .layer(middleware::from_fn_with_state(Arc::clone(self), limits::<S, C>))
            .with_state(Arc::clone(self))
    }

    /// Answers until `stop` ends. Then it takes no new connection, answers the requests that are there, finishes or leaves the
    /// transaction under way, and gives the turn to send back, so the next server need not wait for it.
    pub async fn serve(
        self: &Arc<Self>,
        listener: tokio::net::TcpListener,
        stop: impl Future<Output = ()> + Send + 'static,
    ) -> std::io::Result<Ended> {
        let app = Arc::clone(self);
        let told = async move {
            stop.await;
            println!("Told to end: no new matches, and what is under way is finished.");
            app.service.stop();
            app.stop.send_modify(|s| s.0 = true);
            app.wake();
        };
        let service = self.router().into_make_service_with_connect_info::<SocketAddr>();
        let mut state = self.stop.subscribe();
        let late = async {
            let _told = state.wait_for(|s| s.0).await.is_ok();
            tokio::time::sleep(LAST_ANSWERS).await;
        };
        tokio::select! {
            // Somebody who never ends a request does not hold this up.
            () = late => {}
            done = axum::serve(listener, service).with_graceful_shutdown(told) => done?,
        }
        let mut state = self.stop.subscribe();
        let worked = tokio::time::timeout(LAST_WORK - LAST_ANSWERS, state.wait_for(|s| s.1)).await.is_ok();
        Ok(match tokio::time::timeout(LAST_QUESTION, self.service.store.pending()).await {
            Ok(Ok(None)) if worked => Ended::Clean,
            Ok(Ok(Some(_))) if worked => Ended::UnderWay,
            _ => Ended::Unknown,
        })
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
        let mut stop = self.stop.subscribe();
        tokio::select! {
            _worked = runs.wait_for(|r| r.1 >= next) => {}
            // The order is stored, and the next server matches it.
            _told = stop.wait_for(|s| s.0) => {}
            () = tokio::time::sleep(WAIT_FOR_MATCH) => {}
        }
    }

    /// Works until nothing waits any more: matches, payouts, a transaction without an answer, and new events. False when the time
    /// is up, the program ends, or somebody has to look at it; then the next one goes on. Any number may call it at once: they
    /// all wait for the same worker, and servers wait for each other's turn.
    async fn work_off(&self) -> bool {
        let mut stop = self.stop.subscribe();
        tokio::select! {
            done = self.until_nothing_waits() => done,
            _told = stop.wait_for(|s| s.0) => false,
            () = tokio::time::sleep(self.service.settings().work_within) => false,
        }
    }

    async fn until_nothing_waits(&self) -> bool {
        let (mut runs, mut reads) = (self.runs.subscribe(), self.reads.subscribe());
        loop {
            // The events first: they say who is owed a payout when the store was lost, and what was cancelled on Arc. Only what
            // starts after this line counts, because what runs already may have looked too early.
            let next = reads.borrow().0 + 1;
            self.read.notify_one();
            let read = reads.wait_for(|r| r.1 >= next).await.is_ok_and(|r| r.3);
            let next = runs.borrow().0 + 1;
            self.wake();
            let found = runs.wait_for(|r| r.1 >= next).await.map_or(Found::Stuck, |r| r.2);
            match found {
                Found::Nothing if read => return true,
                Found::Stuck => return false,
                Found::News => {}
                Found::Nothing | Found::Waits => tokio::time::sleep(LOOK_AGAIN.1).await,
            }
        }
    }

    /// Makes sure that the history is not older than a moment, or in any case read again with `again`. False when it could not
    /// be done in time; then there is no point in asking again for the same page.
    async fn read_on(&self, again: bool) -> bool {
        let age = self.service.history_age();
        if !again && age.is_some_and(|age| age < FRESH) {
            return true;
        }
        let quiet = age.is_none_or(|age| age > QUIET);
        let most = if quiet { WAIT_AFTER_QUIET } else { WAIT_FOR_HISTORY };
        let mut reads = self.reads.subscribe();
        let (started, finished, since, _) = *reads.borrow();
        self.read.notify_one();
        // One that hangs was waited for already.
        if started > finished && !self.younger(since, most) {
            return false;
        }
        // After a quiet time the reading that runs is good enough. Otherwise only one that starts now has what just happened.
        let enough = if quiet { finished + 1 } else { started + 1 };
        let mut left = self.service.reading.left.subscribe();
        tokio::select! {
            read = reads.wait_for(|r| r.1 >= enough) => read.is_ok(),
            _far = left.wait_for(|left| quiet && left.is_some_and(|blocks| blocks > FEW_BLOCKS)) => false,
            () = tokio::time::sleep(most) => false,
        }
    }

    /// Whether that was less than this long ago. No, when nobody knows.
    fn younger(&self, at: Option<Duration>, than: Duration) -> bool {
        at.and_then(|at| self.service.clock.age(at)).is_some_and(|age| age < than)
    }

    /// The history can be a match behind the contract. Then it is read once more before "not known" is said.
    async fn market_views(&self) -> Result<Vec<MarketView>, WorkError> {
        let in_time = self.read_on(false).await;
        let views = self.service.markets_view().await?;
        if in_time && views.iter().any(|v| v.volume.is_none()) && self.read_on(true).await {
            return self.service.markets_view().await;
        }
        Ok(views)
    }

    /// One request works the list out, the others wait for it.
    async fn market_list(&self, again: bool) -> Result<Arc<Vec<MarketView>>, WorkError> {
        let mut kept = self.markets.lock().await;
        let changes = self.changes.load(Ordering::Relaxed);
        if let Some((at, made, list)) = kept.as_ref()
            && !again
            && *made == changes
            && self.younger(Some(*at), FRESH)
        {
            return Ok(Arc::clone(list));
        }
        let pauses = self.service.clock.pauses();
        let list = match self.market_views().await {
            Ok(list) => Arc::new(list),
            // Arc says nothing for a moment. The list of a moment ago is better than none, and an order is checked again anyway.
            Err(WorkError::Arc(e)) => match kept.as_ref() {
                Some((at, _, list)) if self.younger(Some(*at), STILL_GOOD) => return Ok(Arc::clone(list)),
                _ => return Err(WorkError::Arc(e)),
            },
            Err(e) => return Err(e),
        };
        *kept = self.service.clock.made(pauses).map(|at| (at, changes, Arc::clone(&list)));
        Ok(list)
    }

    /// An order with every match that Arc has confirmed, if they can be read now.
    async fn order_with_fills(&self, hash: B256) -> Result<Option<OrderView>, WorkError> {
        let view = self.service.order_view(hash).await?;
        let whole = view.as_ref().is_none_or(|v| {
            let read = v.fills.iter().filter_map(|f| f.amount.parse::<u128>().ok()).sum::<u128>();
            v.filled == read.to_string()
        });
        if whole {
            return Ok(view);
        }
        if self.read_on(true).await { self.service.order_view(hash).await } else { Ok(view) }
    }

    fn knows(&self, request: &Request) -> bool {
        let Some(secret) = &self.secret else { return true };
        let shown = request.headers().get(header::AUTHORIZATION).and_then(|h| h.as_bytes().strip_prefix(b"Bearer "));
        shown.is_some_and(|text| secret.is(text))
    }

    async fn answer(&self, who: Option<IpAddr>, kind: Kind, request: Request, next: Next) -> Response {
        if who.is_some_and(|ip| !self.may_call(ip, kind)) {
            return Code::new(StatusCode::TOO_MANY_REQUESTS, "too_many_requests").into_response();
        }
        let Ok(_place) = self.rooms[kind as usize].try_acquire() else {
            return Code::new(StatusCode::SERVICE_UNAVAILABLE, "busy").into_response();
        };
        let response = next.run(request).await;
        let open: usize = self.rooms.iter().map(|r| AT_ONCE - r.available_permits()).sum();
        if self.service.settings().paused_when_idle && open == 1 {
            // This is the last request, so the host pauses the program after it. If the worker is in the middle of a round it
            // would keep the turn while it stands still, and other servers would have to wait until that runs out.
            let mut runs = self.runs.subscribe();
            let started = runs.borrow().0;
            let _late = tokio::time::timeout(LET_IT_END, runs.wait_for(|r| r.1 >= started)).await;
        }
        response
    }

    fn may_call(&self, who: IpAddr, kind: Kind) -> bool {
        // Without the time of the store hardly anything can be done, and nobody can be counted.
        let Some(now) = self.service.clock.now() else { return true };
        let mut callers = self.callers.lock().unwrap_or_else(PoisonError::into_inner);
        let recent = |start: Duration| self.younger(Some(start), Duration::from_secs(60));
        if callers.len() > 10_000 {
            callers.retain(|_, (start, _)| recent(*start));
        }
        let entry = callers.entry((who, kind)).or_insert((now, 0));
        if !recent(entry.0) {
            *entry = (now, 0);
        }
        entry.1 += 1;
        entry.1 <= kind.a_minute()
    }
}

/// Works whenever it is woken, and goes on by itself while a transaction has no answer yet.
async fn worker<S: Store + 'static, C: Chain + 'static>(app: Arc<App<S, C>>) {
    let app = {
        let weak = Arc::downgrade(&app);
        drop(app);
        weak
    };
    let (mut looks, mut trouble) = (0, None);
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
        let found = Found::of(&result);
        app.runs.send_modify(|r| (r.1, r.2) = (r.0, found));
        if result.as_ref().is_ok_and(|steps| steps.iter().any(|s| matches!(s, Step::Done(_)))) {
            app.read.notify_one();
        }
        app.changes.fetch_add(1, Ordering::Relaxed);
        if app.service.stopping() {
            // This last look may have begun before the end was asked for, and then it stopped after the transaction it had.
            app.stop.send_modify(|s| s.1 = true);
            return;
        }
        let now = result.as_ref().err().map(work_code);
        if let Some(code) = now.filter(|_| now != trouble) {
            eprintln!("work: {code}");
        }
        trouble = now;
        looks = match &result {
            // Without the store nobody knows what is under way, so this never gives up. One question at a time.
            Err(WorkError::Store(_)) => 1,
            _ if found == Found::Waits && looks < LOOK_AGAIN.0 => looks + 1,
            _ => 0,
        };
    }
}

/// Reads on whenever it is woken: at the start, by a request, and after a match or a payout. Apart from the worker, so the
/// orders never wait for it.
async fn reader<S: Store + 'static, C: Chain + 'static>(app: Arc<App<S, C>>) {
    let app = {
        let weak = Arc::downgrade(&app);
        drop(app);
        weak
    };
    loop {
        let Some(app) = app.upgrade() else { return };
        if tokio::time::timeout(Duration::from_secs(5), app.read.notified()).await.is_err() {
            continue;
        }
        // The first time after a start nobody has asked for it yet.
        app.service.look_at_clock().await;
        let now = app.service.clock.now();
        app.reads.send_modify(|r| (r.0, r.2) = (r.0 + 1, now));
        let result = loop {
            tokio::select! {
                result = app.service.read_history() => break result,
                // What was read is stored. The answer it waits for will never come.
                () = app.stood.notified() => {}
            }
        };
        if let Err(e) = &result {
            eprintln!("history: {}", work_code(e));
        }
        app.service.reading.left.send_replace(None);
        app.reads.send_modify(|r| (r.1, r.3) = (r.0, result.is_ok()));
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
        WorkError::TurnLost => "busy",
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
            Reject::NotInvited => (StatusCode::FORBIDDEN, "not_invited"),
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

impl From<ListError> for Code {
    fn from(e: ListError) -> Self {
        let (status, code) = match e {
            ListError::Off => (StatusCode::FORBIDDEN, "switched_off"),
            ListError::Bad(code) => (StatusCode::UNPROCESSABLE_ENTITY, code),
            ListError::Expired => (StatusCode::UNPROCESSABLE_ENTITY, "signature_expired"),
            ListError::ValidTooLong => (StatusCode::UNPROCESSABLE_ENTITY, "valid_too_long"),
            ListError::NotProposer => (StatusCode::FORBIDDEN, "not_proposer"),
            ListError::BadSignature => (StatusCode::UNPROCESSABLE_ENTITY, "bad_signature"),
            ListError::WasHidden => (StatusCode::CONFLICT, "market_hidden"),
            ListError::HasMatches => (StatusCode::CONFLICT, "has_matches"),
            ListError::Busy => (StatusCode::SERVICE_UNAVAILABLE, "busy"),
            ListError::Store(_) => (StatusCode::SERVICE_UNAVAILABLE, "store_unavailable"),
            ListError::Arc(_) => (StatusCode::SERVICE_UNAVAILABLE, "arc_unavailable"),
        };
        Self(status, code)
    }
}

const NOT_FOUND: Code = Code(StatusCode::NOT_FOUND, "not_found");
const BAD_REQUEST: Code = Code(StatusCode::BAD_REQUEST, "bad_request");

async fn limits<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>, request: Request, next: Next) -> Response {
    let who = request.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0.ip());
    let kind = Kind::of(&request);
    // First of all: behind a host everybody has the same address, and a stranger must not use up what our site may ask.
    let mut response = if app.knows(&request) {
        // Everything after this goes by the time, and the program may have stood still until now.
        if app.service.look_at_clock().await {
            app.stood.notify_waiters();
        }
        app.answer(who, kind, request, next).await
    } else {
        Code::new(StatusCode::UNAUTHORIZED, "unauthorized").into_response()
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

/// The bond is text like every amount here; the rest is as in the market file.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewMarketBody {
    category: String,
    question: String,
    rule: String,
    if_unclear: String,
    source_name: String,
    source_url: String,
    trading_ends: u64,
    close_time: u64,
    cancel_time: u64,
    dispute_window: u64,
    #[serde(deserialize_with = "whole")]
    bond: u64,
    fee_bps: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AddBody {
    market: NewMarketBody,
    wallet: Address,
    valid_until: u64,
    signature: Bytes,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HideBody {
    wallet: Address,
    valid_until: u64,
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

async fn health<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>) -> Response {
    // The history is read when somebody asks for it. After this an old one means that Arc does not answer.
    let _in_time = app.read_on(false).await;
    json(StatusCode::OK, &app.service.health_view())
}

async fn traders<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path(market): Path<String>,
) -> Result<Response, Code> {
    let wallets = app.service.traders_of(id(&market)?).await?.ok_or(NOT_FOUND)?;
    #[derive(Serialize)]
    struct Body {
        wallets: Vec<Address>,
    }
    Ok(json(StatusCode::OK, &Body { wallets }))
}

async fn markets<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>) -> Result<Response, Code> {
    let list = app.market_list(false).await?;
    #[derive(Serialize)]
    struct Body<'a> {
        markets: &'a [MarketView],
    }
    Ok(json(StatusCode::OK, &Body { markets: &list }))
}

async fn analytics<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>) -> Result<Response, Code> {
    let whole = |v: &AnalyticsView| v.trading.is_some() && v.settlements.is_some() && v.money.is_some();
    // One visitor makes the reading, and the others take what it finds, complete or not.
    let mut kept = app.analytics.lock().await;
    if let Some((at, view)) = kept.as_ref()
        && app.younger(Some(*at), if whole(view) { FRESH_ANALYTICS } else { FRESH_INCOMPLETE })
    {
        return Ok(json(StatusCode::OK, view.as_ref()));
    }
    let pauses = app.service.clock.pauses();
    let list = app.market_list(false).await?;
    let in_time = app.read_on(false).await;
    let mut view = app.service.analytics_view(&list).await?;
    if in_time && (view.trading.is_none() || view.settlements.is_none()) && app.read_on(true).await {
        view = app.service.analytics_view(app.market_list(true).await?.as_ref()).await?;
    }
    if view.markets.iter().any(|m| m.status == "final" && m.locked != "0") {
        // Somebody is not paid yet.
        app.wake();
    }
    let view = Arc::new(view);
    *kept = app.service.clock.made(pauses).map(|at| (at, Arc::clone(&view)));
    Ok(json(StatusCode::OK, view.as_ref()))
}

async fn market<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path(market): Path<String>,
) -> Result<Response, Code> {
    let market = id(&market)?;
    let in_time = app.read_on(false).await;
    let mut view = app.service.market_view(market).await?.ok_or(NOT_FOUND)?;
    if in_time && view.volume.is_none() && app.read_on(true).await {
        view = app.service.market_view(market).await?.ok_or(NOT_FOUND)?;
    }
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
        orders: Vec<OrderView>,
    }
    Ok(json(StatusCode::OK, &Body { orders: app.service.open_orders_view(id(&wallet)?).await? }))
}

async fn portfolio<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path(wallet): Path<String>,
) -> Result<Response, Code> {
    let wallet = id(&wallet)?;
    let list = app.market_list(false).await?;
    let in_time = app.read_on(false).await;
    let mut view = app.service.portfolio_view(wallet, &list).await?;
    if in_time && !view.complete && app.read_on(true).await {
        let list = app.market_list(true).await?;
        view = app.service.portfolio_view(wallet, &list).await?;
    }
    if view.markets.iter().any(|m| m.market.status == "final" && m.market.locked != "0") {
        // Somebody is not paid yet.
        app.wake();
    }
    Ok(json(StatusCode::OK, &view))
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
    let view = app.order_with_fills(id(&hash)?).await?.ok_or(NOT_FOUND)?;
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
        order: Option<OrderView>,
    }
    Ok(json(status, &Body { hash, order: app.order_with_fills(hash).await.ok().flatten() }))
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
    app.changes.fetch_add(1, Ordering::Relaxed);
    #[derive(Serialize)]
    struct Body {
        result: &'static str,
    }
    Ok(json(StatusCode::OK, &Body { result }))
}

async fn add_market<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    body: axum::body::Bytes,
) -> Result<Response, Code> {
    let AddBody { market: m, wallet, valid_until, signature } = read(&body)?;
    let entry = Entry {
        category: m.category,
        question: m.question,
        rule: m.rule,
        if_unclear: m.if_unclear,
        source_name: m.source_name,
        source_url: m.source_url,
        trading_ends: m.trading_ends,
        close_time: m.close_time,
        cancel_time: m.cancel_time,
        dispute_window: m.dispute_window,
        bond: m.bond,
    };
    let by = Signature { wallet, valid_until, bytes: signature };
    let (id, new) = app.service.add_signed_market(entry, m.fee_bps, &by).await?;
    app.changes.fetch_add(1, Ordering::Relaxed);
    if new {
        println!("market {id} added by {wallet}");
    }
    // It is on the list, whatever comes now.
    #[derive(Serialize)]
    struct Body {
        id: B256,
        market: Option<MarketView>,
    }
    let market = app.service.market_view(id).await.ok().flatten();
    Ok(json(if new { StatusCode::CREATED } else { StatusCode::OK }, &Body { id, market }))
}

async fn hide_market<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path(market): Path<String>,
    body: axum::body::Bytes,
) -> Result<Response, Code> {
    let market = id(&market)?;
    let HideBody { wallet, valid_until, signature } = read(&body)?;
    let by = Signature { wallet, valid_until, bytes: signature };
    let hidden = app.service.hide_signed_market(market, &by).await?;
    app.changes.fetch_add(1, Ordering::Relaxed);
    if hidden {
        println!("market {market} hidden by {wallet}");
    }
    #[derive(Serialize)]
    struct Body {
        result: &'static str,
    }
    Ok(json(StatusCode::OK, &Body { result: if hidden { "hidden" } else { "not_listed" } }))
}

// ------------------------------------------------------------------------------- for the owner's console, and the Support page

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FundBody {
    wallet: Address,
    market: B256,
    #[serde(deserialize_with = "whole")]
    usdc: u128,
    yes_cents: u8,
    gap: u8,
}

async fn fund<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    body: axum::body::Bytes,
) -> Result<Response, Code> {
    let b: FundBody = read(&body)?;
    Ok(json(StatusCode::OK, &app.service.fund_plan(b.wallet, b.market, b.usdc, b.yes_cents, b.gap).await?))
}

async fn copy<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    body: axum::body::Bytes,
) -> Result<Response, Code> {
    let from: CopyFrom = read(&body)?;
    Ok(json(StatusCode::OK, &app.service.copy_market(from).await?))
}

async fn activity<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>) -> Result<Response, Code> {
    let _in_time = app.read_on(false).await;
    Ok(json(StatusCode::OK, &app.service.activity().await?))
}

async fn messages<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>) -> Result<Response, Code> {
    #[derive(Serialize)]
    struct Body {
        messages: Vec<Message>,
    }
    let messages = app.service.store.messages(MOST_SHOWN).await.map_err(WorkError::Store)?;
    Ok(json(StatusCode::OK, &Body { messages }))
}

#[derive(Serialize)]
struct KeptBody {
    kept: bool,
}

async fn add_message<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    body: axum::body::Bytes,
) -> Result<Response, Code> {
    let message: NewMessage = read(&body)?;
    let message = message.checked().map_err(|code| Code::new(StatusCode::UNPROCESSABLE_ENTITY, code))?;
    if app.service.store.add_message(message).await.map_err(WorkError::Store)? {
        return Ok(json(StatusCode::CREATED, &KeptBody { kept: true }));
    }
    Err(Code::new(StatusCode::TOO_MANY_REQUESTS, "too_many_requests"))
}

async fn mark_message<S: Store + 'static, C: Chain + 'static>(
    State(app): Shared<S, C>,
    Path(message): Path<String>,
    body: axum::body::Bytes,
) -> Result<Response, Code> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Body {
        done: bool,
    }
    let Body { done } = read(&body)?;
    if app.service.store.mark_message(id(&message)?, done).await.map_err(WorkError::Store)? {
        return Ok(json(StatusCode::OK, &KeptBody { kept: true }));
    }
    Err(NOT_FOUND)
}

/// For our site, after it has answered its visitor. While this is open, a host that pauses programs without requests lets this
/// one go on.
async fn work<S: Store + 'static, C: Chain + 'static>(State(app): Shared<S, C>) -> Response {
    #[derive(Serialize)]
    struct Body {
        state: &'static str,
    }
    json(StatusCode::OK, &Body { state: if app.work_off().await { "done" } else { "waiting" } })
}
