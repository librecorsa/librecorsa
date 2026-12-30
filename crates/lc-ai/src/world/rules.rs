//! A room's race on its host: which cars pass through which, and which stand aside.
//!
//! In a race against AI cars every pair touches. In a private room the page judges each pair by the room's rules (its
//! ghost modes, a car in the pit lane, spun, paused or past the flag), and the host's world, with the host's car, the
//! room's AI cars and the other players' bodies in it, has to follow. The page hands the whole of it in when it changes
//! ([`SimWorld::set_contact_rules`]); none is every pair solid and every car in play. By grid place, not by car, and it
//! stands until the page says otherwise, through a spawn and a race's start.

use super::{MAX_GRID_CARS, MAX_REMOTE_CARS, SimWorld};
use sha2::Sha256;

/// The numbers of [`SimWorld::set_contact_rules`]: the places standing aside, then for each place the places, and for
/// each place the remote cars, that its car passes through; each a bit mask.
pub const CONTACT_RULES_LEN: usize = 1 + 2 * MAX_GRID_CARS;

/// The pairs that pass through each other, and the cars out of play.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ContactRules {
    /// Places whose car stands aside: not stepped (it goes on as it was once back), out of every contact, unseen.
    aside: u32,
    /// By place: the places its car passes through (either car of a pair says it for both).
    cars: [u32; MAX_GRID_CARS],
    /// By place: the remote cars its car passes through.
    remotes: [u32; MAX_GRID_CARS],
}

impl ContactRules {
    /// The rules as the page sends them; `None` for no numbers.
    ///
    /// # Errors
    /// Another count, or a number that is not such a mask.
    fn read(numbers: &[f64]) -> Result<Option<Self>, String> {
        if numbers.is_empty() {
            return Ok(None);
        }
        if numbers.len() != CONTACT_RULES_LEN {
            return Err(format!("contact rules: {} numbers, not {CONTACT_RULES_LEN}", numbers.len()));
        }
        let mask = |x: f64, bits: usize| {
            #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
            if x >= 0.0 && x.fract() == 0.0 && x < f64::from(1u32 << bits) { Ok(x as u32) } else { Err(format!("contact rules: {x} is not a mask of {bits}")) }
        };
        let mut r = Self { aside: mask(numbers[0], MAX_GRID_CARS)?, ..Self::default() };
        for i in 0..MAX_GRID_CARS {
            r.cars[i] = mask(numbers[1 + i], MAX_GRID_CARS)?;
            r.remotes[i] = mask(numbers[1 + MAX_GRID_CARS + i], MAX_REMOTE_CARS)?;
        }
        Ok((r != Self::default()).then_some(r))
    }

    /// The car at `place` stands aside.
    #[must_use]
    pub fn aside(&self, place: u8) -> bool {
        self.aside >> place & 1 != 0
    }

    /// The cars at `a` and `b` pass through each other.
    #[must_use]
    pub fn apart(&self, a: u8, b: u8) -> bool {
        (self.aside >> a | self.aside >> b | self.cars[usize::from(a)] >> b | self.cars[usize::from(b)] >> a) & 1 != 0
    }

    /// The car at `place` and remote car `k` pass through each other.
    #[must_use]
    pub fn apart_from_remote(&self, place: u8, k: usize) -> bool {
        (self.aside >> place | self.remotes[usize::from(place)] >> k) & 1 != 0
    }

    pub(super) fn digest(&self, h: &mut Sha256) {
        use sha2::Digest;
        for m in core::iter::once(&self.aside).chain(&self.cars).chain(&self.remotes) {
            h.update(m.to_le_bytes());
        }
    }
}

impl SimWorld {
    /// The room's contact rules from the next step on, in place of the last ones: [`CONTACT_RULES_LEN`] numbers, or none
    /// for every pair solid.
    ///
    /// # Errors
    /// Not such numbers; nothing changes.
    pub fn set_contact_rules(&mut self, numbers: &[f64]) -> Result<(), String> {
        self.contact_rules = ContactRules::read(numbers)?;
        Ok(())
    }

    /// The contact rules in force, if any.
    #[must_use]
    pub const fn contact_rules(&self) -> Option<&ContactRules> {
        self.contact_rules.as_ref()
    }

    /// The car at `place` stands aside ([`ContactRules::aside`]).
    pub(super) fn stands_aside(&self, place: u8) -> bool {
        self.contact_rules.as_ref().is_some_and(|r| r.aside(place))
    }
}
