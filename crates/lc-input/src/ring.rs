//! The lock-free hand-over from the simulation (or the bridge's page socket) to the real-time force loop: an `rtrb`
//! single-producer single-consumer ring of [`FfbSample`]s. The producer never blocks (a full ring drops the sample);
//! the consumer takes everything queued each tick and keeps the newest, with the one-shot flags of all of them, or,
//! with the 500 Hz playout on ([`crate::playout`]), takes them one by one in order ([`FfbConsumer::pop`]).

#![forbid(unsafe_code)]

use rtrb::{Consumer, Producer, RingBuffer};

/// One force sample. `force` is −1..1 (+ = turn the rim right; the loop clamps whatever comes), `kerb` and `abs` 0..1.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FfbSample {
    pub force: f32,
    pub kerb: f32,
    pub abs: f32,
    /// Rev LED bits, lowest LED first
    pub rev_leds: u16,
    /// [`FfbSample::FLAG_TEST`] and the rest
    pub flags: u16,
    /// The simulation step it came from, when the feeder knows it (the native sidecar does; a page's bridge packet
    /// doesn't): the playout starts over when the steps stop following on ([`crate::playout`])
    pub tick: Option<u32>,
}

impl FfbSample {
    /// Start the direction test
    pub const FLAG_TEST: u16 = 1;
    /// With [`FfbSample::FLAG_TEST`]: the inverted test (left first)
    pub const FLAG_TEST_INVERTED: u16 = 2;
    /// Forget the force now (`Z`)
    pub const FLAG_ZERO: u16 = 4;
    /// The flags that act once and must not be lost when samples are merged
    pub const ONE_SHOT: u16 = Self::FLAG_TEST | Self::FLAG_TEST_INVERTED | Self::FLAG_ZERO;

    /// A plain force sample.
    #[must_use]
    pub const fn force(force: f32, kerb: f32, abs: f32) -> Self {
        Self { force, kerb, abs, rev_leds: 0, flags: 0, tick: None }
    }

    /// This sample, from simulation step `tick`.
    #[must_use]
    pub const fn at_tick(mut self, tick: u32) -> Self {
        self.tick = Some(tick);
        self
    }
}

/// The producing end.
pub struct FfbProducer(Producer<FfbSample>);

/// The consuming end (owned by the force loop).
pub struct FfbConsumer(Consumer<FfbSample>);

/// A ring of `capacity` samples.
#[must_use]
pub fn ffb_ring(capacity: usize) -> (FfbProducer, FfbConsumer) {
    let (p, c) = RingBuffer::new(capacity.max(1));
    (FfbProducer(p), FfbConsumer(c))
}

impl FfbProducer {
    /// Queues a sample; false when the ring is full (the sample is dropped: the loop is behind, and the next one is
    /// newer anyway).
    pub fn push(&mut self, sample: FfbSample) -> bool {
        self.0.push(sample).is_ok()
    }

    /// True once the consumer is gone.
    #[must_use]
    pub fn is_abandoned(&self) -> bool {
        self.0.is_abandoned()
    }
}

impl FfbConsumer {
    /// Takes every queued sample and returns the newest, carrying the one-shot flags of all of them; `None` when the
    /// ring was empty.
    pub fn drain_latest(&mut self) -> Option<FfbSample> {
        let mut latest: Option<FfbSample> = None;
        let mut flags = 0;
        while let Ok(s) = self.0.pop() {
            flags |= s.flags & FfbSample::ONE_SHOT;
            latest = Some(s);
        }
        latest.map(|mut s| {
            s.flags |= flags;
            s
        })
    }

    /// Takes the oldest queued sample; `None` when the ring is empty.
    pub fn pop(&mut self) -> Option<FfbSample> {
        self.0.pop().ok()
    }

    /// True once the producer is gone.
    #[must_use]
    pub fn is_abandoned(&self) -> bool {
        self.0.is_abandoned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drains_to_the_newest_keeping_one_shot_flags() {
        let (mut p, mut c) = ffb_ring(8);
        assert_eq!(c.drain_latest(), None);
        assert!(p.push(FfbSample { flags: FfbSample::FLAG_TEST, ..FfbSample::force(0.1, 0.0, 0.0) }));
        assert!(p.push(FfbSample { rev_leds: 3, ..FfbSample::force(0.2, 0.5, 0.0) }));
        let s = c.drain_latest().expect("two queued");
        assert_eq!((s.force, s.kerb, s.rev_leds), (0.2, 0.5, 3));
        assert_eq!(s.flags, FfbSample::FLAG_TEST);
        assert_eq!(c.drain_latest(), None);
    }

    #[test]
    fn a_full_ring_drops_without_blocking() {
        let (mut p, mut c) = ffb_ring(2);
        assert!(p.push(FfbSample::force(0.1, 0.0, 0.0)));
        assert!(p.push(FfbSample::force(0.2, 0.0, 0.0)));
        assert!(!p.push(FfbSample::force(0.3, 0.0, 0.0)));
        assert_eq!(c.drain_latest().map(|s| s.force), Some(0.2));
        drop(p);
        assert!(c.is_abandoned());
    }

    #[test]
    fn pops_in_order_with_ticks() {
        let (mut p, mut c) = ffb_ring(4);
        assert!(p.push(FfbSample::force(0.1, 0.0, 0.0).at_tick(7)));
        assert!(p.push(FfbSample::force(0.2, 0.0, 0.0).at_tick(8)));
        assert_eq!(c.pop().map(|s| (s.force, s.tick)), Some((0.1, Some(7))));
        assert_eq!(c.pop().map(|s| (s.force, s.tick)), Some((0.2, Some(8))));
        assert_eq!(c.pop(), None);
        assert_eq!(FfbSample::force(0.3, 0.0, 0.0).tick, None);
    }
}
