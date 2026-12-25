//! [`Shared`]: a value a car's clones share, copied on its first write.
//!
//! A world's clone (a flashback snapshot) holds a car's whole state. What no step changes (the car's config, its tyre
//! and wing tables) is shared between the live car and every snapshot of it instead of being copied with each.

use alloc::sync::Arc;
use core::fmt;
use core::ops::{Deref, DerefMut};

/// `T` behind a shared pointer: reads go straight through; the first write after a clone copies it.
#[derive(Clone, Default, PartialEq)]
pub struct Shared<T>(Arc<T>);

impl<T> Shared<T> {
    #[must_use]
    pub fn new(value: T) -> Self {
        Self(Arc::new(value))
    }

    /// Whether `a` and `b` share one value (no write since one was cloned from the other).
    #[must_use]
    pub fn ptr_eq(a: &Self, b: &Self) -> bool {
        Arc::ptr_eq(&a.0, &b.0)
    }
}

impl<T> From<T> for Shared<T> {
    fn from(value: T) -> Self {
        Self::new(value)
    }
}

impl<T> Deref for Shared<T> {
    type Target = T;
    fn deref(&self) -> &T {
        &self.0
    }
}

impl<T: Clone> DerefMut for Shared<T> {
    fn deref_mut(&mut self) -> &mut T {
        Arc::make_mut(&mut self.0)
    }
}

impl<T: fmt::Debug> fmt::Debug for Shared<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}
