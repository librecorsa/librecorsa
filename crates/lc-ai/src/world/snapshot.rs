//! Flashback's snapshots: whole worlds saved into slots the page picks, and restored from them.
//!
//! A snapshot is the world's clone (everything that feeds the physics, the drivers and their plans, the holds,
//! retirements, the latched field command and the incident count). What the clone shares instead of copying is what
//! no step changes: the collider, the walls, the AI track, the class lines and the drive plans.

use super::SimWorld;

/// The page's snapshot slots. The page owns the map from race time to slot (its tiered ring: the last minute a
/// second apart, older ones wider); this only keeps what was saved where.
#[derive(Debug, Default)]
pub struct SnapshotRing {
    slots: Vec<Option<SimWorld>>,
}

impl SnapshotRing {
    /// `capacity` empty slots.
    #[must_use]
    pub fn new(capacity: usize) -> Self {
        Self { slots: (0..capacity).map(|_| None).collect() }
    }

    /// The number of slots.
    #[must_use]
    pub fn capacity(&self) -> usize {
        self.slots.len()
    }

    /// The number of slots holding a snapshot.
    #[must_use]
    pub fn used(&self) -> usize {
        self.slots.iter().filter(|s| s.is_some()).count()
    }

    /// The step saved in `slot`, if any.
    #[must_use]
    pub fn step_of(&self, slot: usize) -> Option<u64> {
        self.slots.get(slot).and_then(Option::as_ref).map(SimWorld::steps)
    }

    /// Saves `world` into `slot` (over what was there) and returns its step.
    ///
    /// # Errors
    /// A slot past the capacity; nothing changes.
    pub fn save(&mut self, slot: usize, world: &SimWorld) -> Result<u64, String> {
        let cap = self.slots.len();
        let s = self.slots.get_mut(slot).ok_or_else(|| format!("snapshot: slot {slot} is not 0..{cap}"))?;
        let mut snap = world.clone();
        // A test's recording of field commands is not the world's
        snap.field_cmd_log = None;
        *s = Some(snap);
        Ok(world.steps())
    }

    /// Puts `world` back to the snapshot in `slot` and returns its step. The slot keeps it, to restore again. A
    /// recording of field commands under way goes on.
    ///
    /// # Errors
    /// A slot past the capacity, or an empty one; nothing changes.
    pub fn restore(&self, slot: usize, world: &mut SimWorld) -> Result<u64, String> {
        let snap = self
            .slots
            .get(slot)
            .ok_or_else(|| format!("snapshot: slot {slot} is not 0..{}", self.slots.len()))?
            .as_ref()
            .ok_or_else(|| format!("snapshot: slot {slot} is empty"))?;
        let log = world.field_cmd_log.take();
        *world = snap.clone();
        world.field_cmd_log = log;
        Ok(world.steps())
    }
}
