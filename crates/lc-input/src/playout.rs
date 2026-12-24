//! The 500 Hz playout: every simulation step's force reaches the wheel at its own 2 ms tick, in order.
//!
//! The page advances the simulation once a display frame, several 2 ms steps at a time, so the force samples come in
//! bursts: about 8 every 16.7 ms at 60 fps. The plain force loop keeps the newest of each burst
//! ([`crate::ring::FfbConsumer::drain_latest`]), so the wheel gets a staircase at the frame rate and the steps between
//! (a kerb's strikes, the road's texture) are lost. With the playout on, the loop queues them here and plays one a tick:
//!
//! - **At once, holding through a gap.** A sample plays on the first tick the samples before it leave free. With
//!   nothing queued the force holds where it is: no sample is made up.
//! - **Cap** ([`PlayoutConfig::max_depth`]). A burst that would queue more drops the oldest, so after a stalled frame the
//!   wheel skips ahead rather than running late.
//! - **Trim** ([`PlayoutConfig::floor`], [`PlayoutConfig::window`]). A queue that never ran down to `floor` in a whole
//!   window drops what it had over that, so a frame that came early doesn't leave the wheel late for good.
//! - **Flush.** A sample whose simulation step doesn't follow the one queued before it (a new session, a rewind, a jump)
//!   starts the queue over, as does a zero ([`Playout::clear`]).
//!
//! The added latency is the queue's: the newest sample of a burst plays after the rest of its burst, about one page
//! frame less one tick (≈ 14.7 ms at 60 fps, ≈ 5 ms at 144 fps), plus up to `floor` ticks until a trim. The queue never
//! holds more than `max_depth` ticks (48 ms), so every queued sample plays before the 50 ms idle zero, which counts
//! from the last sample's arrival as without the playout.
//!
//! [`PlayoutSwitch`] turns it on and off from any thread (the loop reads it every tick) and carries the counters,
//! [`PlayoutStats`].

#![forbid(unsafe_code)]

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

use crate::ring::FfbSample;

/// The queue's slots (the most [`PlayoutConfig::max_depth`] can be).
pub const QUEUE_SLOTS: usize = 64;
/// A gap longer than this (ticks, 50 ms) is the force stopping, not a late frame: it isn't counted as held.
const STREAM_GAP_TICKS: u64 = 25;
/// One tick (ms), for the counters.
const TICK_MS: f64 = 2.0;

/// How the queue keeps up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlayoutConfig {
    /// Most samples queued (ticks): a burst past it drops its oldest
    pub max_depth: usize,
    /// Samples a trim leaves queued
    pub floor: usize,
    /// Ticks the queue must stay above `floor` before the excess is trimmed
    pub window: u32,
}

impl Default for PlayoutConfig {
    /// 24 samples at most (48 ms: a whole frame at 30 fps with room to spare, under the 50 ms idle zero), trimmed to 2
    /// after 100 ms that never ran lower.
    fn default() -> Self {
        Self { max_depth: 24, floor: 2, window: 50 }
    }
}

#[derive(Debug, Default)]
struct Shared {
    on: AtomicBool,
    pushed: AtomicU64,
    played: AtomicU64,
    held: AtomicU64,
    dropped: AtomicU64,
    flushed: AtomicU64,
    in_order: AtomicU64,
    depth: AtomicU64,
    depth_max: AtomicU64,
    age_sum: AtomicU64,
    age_max: AtomicU64,
    newest: AtomicU64,
    newest_age_sum: AtomicU64,
    newest_age_max: AtomicU64,
}

/// Turns the playout on or off from any thread, and reads its counters. Clones share one switch.
#[derive(Clone, Debug, Default)]
pub struct PlayoutSwitch(Arc<Shared>);

/// What the playout did, since it started or [`PlayoutSwitch::reset_stats`].
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct PlayoutStats {
    pub on: bool,
    /// Samples queued
    pub pushed: u64,
    /// Samples played, one a tick
    pub played: u64,
    /// Ticks the force held between two samples for want of one (a late frame)
    pub held: u64,
    /// Samples cut by the cap or a trim
    pub dropped: u64,
    /// Samples thrown away by a zero, a step that didn't follow on, or the switch
    pub flushed: u64,
    /// Plays whose simulation step followed the one played before
    pub in_order: u64,
    /// Samples queued now, and the most there were
    pub depth: u64,
    pub max_depth: u64,
    /// How long a sample waited in the queue (ms)
    pub mean_age_ms: f64,
    pub max_age_ms: f64,
    /// How long the newest sample of each burst waited (ms): what the playout adds, as the plain loop plays that one
    /// on the tick it arrives
    pub mean_newest_age_ms: f64,
    pub max_newest_age_ms: f64,
}

#[allow(clippy::cast_precision_loss)]
fn mean_ms(sum: u64, n: u64) -> f64 {
    if n == 0 { 0.0 } else { sum as f64 / n as f64 * TICK_MS }
}

#[allow(clippy::cast_precision_loss)]
const fn ms(ticks: u64) -> f64 {
    ticks as f64 * TICK_MS
}

impl PlayoutSwitch {
    /// A switch, on or off.
    #[must_use]
    pub fn new(on: bool) -> Self {
        let s = Self::default();
        s.set(on);
        s
    }

    /// Turns it on or off; the loop follows on its next tick.
    pub fn set(&self, on: bool) {
        self.0.on.store(on, Ordering::Relaxed);
    }

    /// Whether it is on.
    #[must_use]
    pub fn is_on(&self) -> bool {
        self.0.on.load(Ordering::Relaxed)
    }

    /// The counters now.
    #[must_use]
    pub fn stats(&self) -> PlayoutStats {
        let s = &self.0;
        let get = |a: &AtomicU64| a.load(Ordering::Relaxed);
        let played = get(&s.played);
        PlayoutStats {
            on: self.is_on(),
            pushed: get(&s.pushed),
            played,
            held: get(&s.held),
            dropped: get(&s.dropped),
            flushed: get(&s.flushed),
            in_order: get(&s.in_order),
            depth: get(&s.depth),
            max_depth: get(&s.depth_max),
            mean_age_ms: mean_ms(get(&s.age_sum), played),
            max_age_ms: ms(get(&s.age_max)),
            mean_newest_age_ms: mean_ms(get(&s.newest_age_sum), get(&s.newest)),
            max_newest_age_ms: ms(get(&s.newest_age_max)),
        }
    }

    /// Starts the counters over (the switch stays as it is).
    pub fn reset_stats(&self) {
        let s = &self.0;
        for a in [
            &s.pushed,
            &s.played,
            &s.held,
            &s.dropped,
            &s.flushed,
            &s.in_order,
            &s.depth_max,
            &s.age_sum,
            &s.age_max,
            &s.newest,
            &s.newest_age_sum,
            &s.newest_age_max,
        ] {
            a.store(0, Ordering::Relaxed);
        }
    }

    fn add(a: &AtomicU64, n: u64) {
        a.fetch_add(n, Ordering::Relaxed);
    }
}

#[derive(Clone, Copy, Debug, Default)]
struct Entry {
    sample: FfbSample,
    /// The loop tick it arrived on
    arrived: u64,
    /// The newest of its burst
    newest: bool,
}

/// The queue between the force ring and the shaper. Fixed size: nothing allocates once it is made.
#[derive(Debug)]
pub struct Playout {
    config: PlayoutConfig,
    switch: PlayoutSwitch,
    slots: [Entry; QUEUE_SLOTS],
    head: usize,
    len: usize,
    /// Ticks run
    clock: u64,
    /// The step of the last sample queued, and of the last played
    last_in: Option<u32>,
    last_out: Option<u32>,
    window_left: u32,
    window_min: usize,
    /// Ticks since a sample last played
    since_play: u64,
}

impl Playout {
    /// An empty queue, on and off with `switch`.
    #[must_use]
    pub fn new(config: PlayoutConfig, switch: PlayoutSwitch) -> Self {
        let config = PlayoutConfig { max_depth: config.max_depth.clamp(1, QUEUE_SLOTS), floor: config.floor, window: config.window.max(1) };
        Self {
            config,
            switch,
            slots: [Entry::default(); QUEUE_SLOTS],
            head: 0,
            len: 0,
            clock: 0,
            last_in: None,
            last_out: None,
            window_left: config.window,
            window_min: usize::MAX,
            since_play: u64::MAX,
        }
    }

    /// Its switch.
    #[must_use]
    pub const fn switch(&self) -> &PlayoutSwitch {
        &self.switch
    }

    /// Samples queued.
    #[must_use]
    pub const fn depth(&self) -> usize {
        self.len
    }

    fn drop_oldest(&mut self, n: usize) -> u64 {
        let n = n.min(self.len);
        self.head = (self.head + n) % QUEUE_SLOTS;
        self.len -= n;
        n as u64
    }

    /// Queues `sample`, the next of the burst arriving this tick.
    pub fn push(&mut self, sample: FfbSample) {
        if let (Some(t), Some(last)) = (sample.tick, self.last_in) {
            if t != last.wrapping_add(1) {
                self.clear();
            }
        }
        self.last_in = sample.tick;
        if self.len >= self.config.max_depth {
            let n = self.drop_oldest(self.len + 1 - self.config.max_depth);
            PlayoutSwitch::add(&self.switch.0.dropped, n);
        }
        let at = (self.head + self.len) % QUEUE_SLOTS;
        self.slots[at] = Entry { sample, arrived: self.clock, newest: false };
        self.len += 1;
        PlayoutSwitch::add(&self.switch.0.pushed, 1);
        self.switch.0.depth_max.fetch_max(self.len as u64, Ordering::Relaxed);
    }

    /// The burst that arrived this tick is all queued: marks its newest sample, the one the plain loop would play now.
    pub fn end_burst(&mut self) {
        if self.len > 0 {
            let at = (self.head + self.len - 1) % QUEUE_SLOTS;
            if self.slots[at].arrived == self.clock {
                self.slots[at].newest = true;
            }
        }
    }

    /// Forgets everything queued (a zero, a new stream, the switch).
    pub fn clear(&mut self) {
        PlayoutSwitch::add(&self.switch.0.flushed, self.len as u64);
        self.len = 0;
        self.last_in = None;
        self.last_out = None;
        self.window_left = self.config.window;
        self.window_min = usize::MAX;
        self.switch.0.depth.store(0, Ordering::Relaxed);
    }

    /// One tick: the sample to play now, or `None` to hold the force where it is.
    pub fn play(&mut self) -> Option<FfbSample> {
        let s = &self.switch.0;
        let out = if self.len > 0 {
            let e = self.slots[self.head];
            self.head = (self.head + 1) % QUEUE_SLOTS;
            self.len -= 1;
            let age = self.clock - e.arrived;
            PlayoutSwitch::add(&s.played, 1);
            PlayoutSwitch::add(&s.age_sum, age);
            s.age_max.fetch_max(age, Ordering::Relaxed);
            if e.newest {
                PlayoutSwitch::add(&s.newest, 1);
                PlayoutSwitch::add(&s.newest_age_sum, age);
                s.newest_age_max.fetch_max(age, Ordering::Relaxed);
            }
            if let (Some(t), Some(prev)) = (e.sample.tick, self.last_out) {
                if t == prev.wrapping_add(1) {
                    PlayoutSwitch::add(&s.in_order, 1);
                }
            }
            // The ticks held since the last sample, when they were a late frame rather than the force stopping
            if self.since_play > 0 && self.since_play <= STREAM_GAP_TICKS {
                PlayoutSwitch::add(&s.held, self.since_play);
            }
            self.since_play = 0;
            self.last_out = e.sample.tick;
            Some(e.sample)
        } else {
            self.since_play = self.since_play.saturating_add(1);
            None
        };
        self.window_min = self.window_min.min(self.len);
        self.window_left -= 1;
        if self.window_left == 0 {
            if self.window_min > self.config.floor && self.window_min != usize::MAX {
                let n = self.drop_oldest(self.window_min - self.config.floor);
                PlayoutSwitch::add(&self.switch.0.dropped, n);
            }
            self.window_left = self.config.window;
            self.window_min = usize::MAX;
        }
        self.switch.0.depth.store(self.len as u64, Ordering::Relaxed);
        self.clock += 1;
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(tick: u32) -> FfbSample {
        #[allow(clippy::cast_precision_loss)]
        FfbSample::force(tick as f32 / 1000.0, 0.0, 0.0).at_tick(tick)
    }

    fn burst(p: &mut Playout, from: u32, n: u32) {
        for t in from..from + n {
            p.push(sample(t));
        }
        p.end_burst();
    }

    #[test]
    fn plays_a_burst_one_a_tick_in_order_then_holds() {
        let sw = PlayoutSwitch::new(true);
        let mut p = Playout::new(PlayoutConfig::default(), sw.clone());
        burst(&mut p, 1, 8);
        let played: Vec<_> = (0..10).map(|_| p.play().and_then(|s| s.tick)).collect();
        assert_eq!(played, [Some(1), Some(2), Some(3), Some(4), Some(5), Some(6), Some(7), Some(8), None, None]);
        let st = sw.stats();
        assert_eq!((st.pushed, st.played, st.in_order, st.dropped, st.held), (8, 8, 7, 0, 0));
        // The newest waited 7 ticks behind the rest of its burst
        assert!((st.max_newest_age_ms - 14.0).abs() < 1e-9, "{st:?}");
        // The next burst after the gap: the two ticks held count as a late frame
        burst(&mut p, 9, 1);
        assert_eq!(p.play().and_then(|s| s.tick), Some(9));
        assert_eq!(sw.stats().held, 2);
    }

    #[test]
    fn a_burst_past_the_cap_drops_its_oldest() {
        let sw = PlayoutSwitch::new(true);
        let mut p = Playout::new(PlayoutConfig::default(), sw.clone());
        burst(&mut p, 1, 50);
        assert_eq!(p.depth(), 24);
        assert_eq!(p.play().and_then(|s| s.tick), Some(27), "the newest 24 kept");
        assert_eq!(sw.stats().dropped, 26);
    }

    #[test]
    fn an_early_frame_is_trimmed_back_to_the_floor() {
        let sw = PlayoutSwitch::new(true);
        let mut p = Playout::new(PlayoutConfig { max_depth: 24, floor: 2, window: 50 }, sw.clone());
        // Ten extra samples ahead, then one sample a tick: the queue never runs below 10 in the window
        burst(&mut p, 1, 10);
        let mut lowest_after_trim = usize::MAX;
        for (i, tick) in (0..120).zip(11..) {
            burst(&mut p, tick, 1);
            p.play();
            if i > 60 {
                lowest_after_trim = lowest_after_trim.min(p.depth());
            }
        }
        assert_eq!(lowest_after_trim, 2, "trimmed to the floor");
        assert_eq!(sw.stats().dropped, 8);
    }

    #[test]
    fn a_step_that_does_not_follow_on_starts_over() {
        let sw = PlayoutSwitch::new(true);
        let mut p = Playout::new(PlayoutConfig::default(), sw.clone());
        burst(&mut p, 100, 5);
        p.play();
        // A rewind: step 40 after 104
        burst(&mut p, 40, 3);
        assert_eq!(p.depth(), 3);
        assert_eq!(p.play().and_then(|s| s.tick), Some(40));
        assert_eq!(sw.stats().flushed, 4);
        // Samples without steps (a page's bridge packets) never flush
        p.push(FfbSample::force(0.5, 0.0, 0.0));
        p.push(FfbSample::force(0.6, 0.0, 0.0));
        assert_eq!(p.depth(), 4);
    }

    #[test]
    fn clear_forgets_and_counts() {
        let sw = PlayoutSwitch::new(true);
        let mut p = Playout::new(PlayoutConfig::default(), sw.clone());
        burst(&mut p, 1, 6);
        p.clear();
        assert_eq!(p.play(), None);
        assert_eq!(sw.stats().flushed, 6);
        sw.reset_stats();
        assert_eq!(sw.stats(), PlayoutStats { on: true, ..PlayoutStats::default() });
    }
}
