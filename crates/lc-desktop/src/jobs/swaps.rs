//! What a converter that was ended while it put a circuit or a car in its package left in the mods folder
//! (`scripts/mods/lib/package-swap.ts`, Go's `settleSwaps`): the new folder it was copying (`.<package>.<item>.new`), and
//! the installed one it had put aside (`….old`), which comes back when nothing has taken its place. So an installed mod
//! is never lost to a conversion that failed or was cancelled.

use std::path::Path;

use crate::mods::is_package_id;
use crate::toolchain::while_held;

/// Brings back what was put aside, and clears the rest. Only while no conversion runs, but the one that calls it.
pub fn settle_swaps(mods_dir: &Path) {
    settle(mods_dir, true);
}

/// Only brings back what was put aside, for the launcher's start: what was installed is in the game's list again even
/// when nothing is converted, and an import run in a terminal may be at work in the same folder.
pub fn restore_swaps(mods_dir: &Path) {
    settle(mods_dir, false);
}

fn settle(mods_dir: &Path, clear: bool) {
    let Ok(entries) = std::fs::read_dir(mods_dir) else { return };
    let there = |p: &Path| std::fs::symlink_metadata(p).is_ok();
    for e in entries.flatten() {
        let Ok(name) = e.file_name().into_string() else { continue };
        let Some(name) = name.strip_prefix('.').filter(|_| e.file_type().is_ok_and(|t| t.is_dir())) else { continue };
        let (swap, old) = match (name.strip_suffix(".old"), name.strip_suffix(".new")) {
            (Some(swap), _) => (swap, true),
            (None, Some(swap)) => (swap, false),
            (None, None) => continue,
        };
        // <package>.<item>: a package's id holds a dot, an item's none
        let Some((id, item)) = swap.rsplit_once('.').filter(|(id, item)| is_package_id(id) && !item.is_empty()) else { continue };
        let at = e.path();
        let package = mods_dir.join(id);
        let place = if there(&at.join("track_data.json")) { package.join(item) } else { package.join("cars").join(item) };
        if old && !there(&place) {
            if there(&package) && place.parent().is_some_and(|p| std::fs::create_dir_all(p).is_ok()) {
                let _ = while_held(|| std::fs::rename(&at, &place));
            }
        } else if clear {
            let _ = std::fs::remove_dir_all(&at);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Go's TestSettleSwaps
    #[test]
    fn swaps_are_settled() {
        let mods = std::env::temp_dir().join(format!("lc-desktop-swaps-{}-{}", std::process::id(), crate::random_hex(4)));
        let write = |rel: &str, body: &str| {
            let p = mods.join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, body).unwrap();
        };
        let read = |rel: &str| std::fs::read_to_string(mods.join(rel)).ok();
        // Ended between the two renames: the installed circuit and car are put aside, the new one's copy half there
        write("me.tracks/mod.json", "{}");
        write(".me.tracks.ring.old/track_data.json", "installed");
        write(".me.tracks.ring.new/track_data.json", "half");
        write("me.cars/mod.json", "{}");
        write(".me.cars.gt.old/car.json", "installed car");
        // Ended after them: the new one is in place
        write("me.cars/cars/kart/car.json", "new kart");
        write(".me.cars.kart.old/car.json", "old kart");
        // A package that is gone, and what isn't a swap's
        write(".gone.pkg.ring.old/track_data.json", "x");
        write(".notes.old/a.txt", "mine");
        write(".git/config", "mine");
        write(".me.tracks..old/a.txt", "mine");

        restore_swaps(&mods);
        assert_eq!(read("me.tracks/ring/track_data.json").as_deref(), Some("installed"));
        assert_eq!(read("me.cars/cars/gt/car.json").as_deref(), Some("installed car"));
        assert_eq!(read(".me.tracks.ring.new/track_data.json").as_deref(), Some("half"), "a start clears nothing: an import may be running");
        assert_eq!(read(".me.cars.kart.old/car.json").as_deref(), Some("old kart"));

        settle_swaps(&mods);
        assert_eq!(read("me.tracks/ring/track_data.json").as_deref(), Some("installed"));
        assert_eq!(read("me.cars/cars/kart/car.json").as_deref(), Some("new kart"));
        assert!(!mods.join(".me.tracks.ring.new").exists() && !mods.join(".me.cars.kart.old").exists());
        assert_eq!(read(".gone.pkg.ring.old/track_data.json").as_deref(), Some("x"));
        for mine in [".notes.old/a.txt", ".git/config", ".me.tracks..old/a.txt"] {
            assert_eq!(read(mine).as_deref(), Some("mine"), "{mine}");
        }
        settle_swaps(&mods.join("missing"));
        let _ = std::fs::remove_dir_all(mods);
    }
}
