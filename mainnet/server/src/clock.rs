//! What time it is, also after this program stood still.
//!
//! A host may pause the program while no request is open. The clock of the computer can stand still meanwhile, so what was read
//! an hour ago would look a second old. The time of the database goes on. Each request asks for it first, and the computer's
//! clock only counts from there.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// Two answers can overtake each other, and the way to the database takes time. More than this is a pause.
const SLACK: Duration = Duration::from_secs(1);

/// Times are since 1970, by the clock of the store.
#[derive(Default)]
pub struct Clock(Mutex<State>);

#[derive(Clone, Copy, Default)]
struct State {
    /// The last answer of the store, and when it came.
    last: Option<(Duration, Instant)>,
    /// The store did not answer once, so nobody knows how long that took.
    lost: bool,
    /// How often it stood still.
    pauses: u64,
}

impl State {
    fn now(&self) -> Option<Duration> {
        self.last.map(|(time, at)| time + at.elapsed())
    }
}

impl Clock {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// `None` while the store has not said it.
    pub fn now(&self) -> Option<Duration> {
        self.lock().now()
    }

    /// The store's answer. True when this program stood still since the last one, or may have.
    pub fn set(&self, time: Duration) -> bool {
        let mut state = self.lock();
        let stood = state.lost || state.now().is_some_and(|now| now.abs_diff(time) > SLACK);
        let pauses = state.pauses + u64::from(stood);
        *state = State { last: Some((time, Instant::now())), lost: false, pauses };
        stood
    }

    /// The store did not answer. Everything that is kept counts as old from now on.
    pub fn forget(&self) {
        let mut state = self.lock();
        *state = State { last: None, lost: true, ..*state };
    }

    /// Before something is worked out that will be kept: goes into `made`.
    pub fn pauses(&self) -> u64 {
        self.lock().pauses
    }

    /// The time now for something that was just worked out. `None` when the program stood still in the middle of it, so a part
    /// of it is from before. A pause that nobody has noticed yet makes this time an old one, and it counts as old afterwards.
    pub fn made(&self, pauses: u64) -> Option<Duration> {
        let state = self.lock();
        state.now().filter(|_| state.pauses == pauses)
    }

    /// How long ago that was. `None` when that is not known.
    pub fn age(&self, at: Duration) -> Option<Duration> {
        let now = self.now()?;
        if at > now + SLACK { None } else { Some(now.saturating_sub(at)) }
    }
}
