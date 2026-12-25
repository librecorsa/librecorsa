//! What a V4 tyre's rubber still grips with once its whole patch slides.
//!
//! Past the peak the tread rubs over the road, and rubber that rubs faster grips less: the asperities heat it as it goes
//! ("flash" heat, gone again when it leaves the patch) and the hot rubber loses less energy in them; on a wet road the
//! film under it thickens. So the loss follows the speed the patch slides at beyond the peak, not the slip angle or the
//! slip ratio, and one law serves a tyre that is sideways, a locked wheel and a spinning one:
//!
//! `grip = (L + (1 − L) e^(−v_s (1 − 1/θ)² / v_fade)) / (1 + s v_p)`, at a sliding speed `v_s` and `θ` times the peak's
//! slip. `(1 − 1/θ)²` is the sliding's weight past the peak: none at `θ = 1`, where the force and its slope stay the
//! curve's own, and 1 for a locked wheel. The last factor is the compound's own small loss with sliding speed (`s` per
//! m/s): all of the loss up to the peak, as before, and past it no more than it is there (`v_p`, the sliding speed the
//! tyre has at its peak at this road speed), so `L` is a share of the peak the tyre has at that speed.
//!
//! The heat that stays in the tread (its skin and bulk, `tyre_flash_thermal`, `thermal_v4`) comes on top, and with it
//! what a locked wheel loses more than a turning one, rubbing on one spot ([`crate::v4::thermal_v4::held_patch_heat`]).
//!
//! `L`, the share left at speed, and `v_fade` are a matter of the rubber and the road ([`Slide`]):
//!
//! - a racing slick's, [`SLICK`]: E. Fina, "The friction of racing tyres", PhD thesis, University of Surrey, 2016,
//!   fig. 5.4.3 b: a racing compound on a circuit's surface, both measured, in a model of the patch. The force is down to
//!   0.75 of its peak at 8 m/s of sliding and still falling. P. Haney's race tyre text has 30 % gone "within a few
//!   degrees". A tread block of a racing compound at 27 m/s keeps 0.74 (arXiv 2602.22078, theory).
//! - a road tyre's, [`ROAD`]: it falls later than a slick and on to much the same share. The same thesis's road compound
//!   keeps 0.93 at 8 m/s. Locked, a car tyre of 2010 on two dry asphalts keeps 0.74 to 0.82 at 32 km/h, 0.60 at 64 (so do
//!   two others) and 0.58 to 0.65 at 100 (TRL PPR 496). That is one trailer on one test track, and whole cars lose less:
//!   20 late ones stop about 12 % harder with ABS than with their wheels locked (SAE 2023-01-0616), which puts the locked
//!   share at 0.82 to 0.87 over a stop. The law lies between the two: 0.85, 0.78 and 0.75, and 0.79 over a stop from 100.
//! - a period one's, [`PERIOD`]: car tyres of the 1960s and 70s fell less. TRB Research Record 621 (1976), fig. 5, at
//!   13 m/s: 0.93 of the peak sideways on, 0.88 with the wheel locked; a car of 1964 kept 0.82 locked, much the same at
//!   any speed (Texas Transportation Institute, Research Report 163-2F, 1974).
//! - any tyre's on a wet road, [`WET`]: the same TRB tests on wet concrete at 13 m/s: 0.80 of the peak at 45°, 0.67 at 90°,
//!   0.63 with the wheel locked. The tyre of 2010 on two wet asphalts, locked: 0.64 to 0.67 at 32 km/h, 0.49 to 0.52 at
//!   100; the law's 0.73 and 0.61 keep the same distance from it as on a dry road. No rain tyre's figures were found.
//!
//! No measured force of a racing slick past 15° of slip was found either: the slick's level is good to about ± 0.08.

use lc_math::det64;

use crate::config::TyresCompoundData;
use crate::v4::belt::TyreConstruction;

/// A tyre's grip once it slides.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slide {
    /// The share of its peak grip it keeps sliding at speed.
    pub level: f64,
    /// The sliding speed over which it falls to that (m/s).
    pub fade_ms: f64,
}

/// A racing slick (and a rain tyre on a dry road).
pub const SLICK: Slide = Slide { level: 0.70, fade_ms: 3.0 };
/// A road tyre, on a dry road.
pub const ROAD: Slide = Slide { level: 0.72, fade_ms: 12.0 };
/// A tyre of the 1960s and 70s with a road tyre's rubber, on a dry road.
pub const PERIOD: Slide = Slide { level: 0.87, fade_ms: 3.0 };
/// Any tyre, on a wet road.
pub const WET: Slide = Slide { level: 0.60, fade_ms: 8.0 };

impl Slide {
    /// A compound's on a dry road.
    #[must_use]
    pub fn dry(td: &TyresCompoundData) -> Self {
        let tread_mm = td.wet_traits.as_ref().and_then(|t| t.tread_depth_mm);
        if tread_mm == Some(0.0) {
            return SLICK;
        }
        // Grooved, and no rain compound (whose working range lies tens of degrees lower)
        let road_tread = tread_mm.is_some() && td.wet_traits.as_ref().is_some_and(|t| t.temp_shift_c >= -5.0);
        // The heat law's own road and period tyres (`dry_overheat_sensitivity_for_compound`)
        let road_rubber = td.thermal_data.surface_heat_capacity <= 1200.0 && td.model_data.dy0 <= 1.30;
        if road_tread || road_rubber { ROAD } else { SLICK }
    }

    /// This tyre's, built as `construction`: a racing car's cross-ply with road rubber is of the 1960s or 70s.
    #[must_use]
    pub fn built(self, construction: TyreConstruction) -> Self {
        if self == ROAD && construction == TyreConstruction::BiasSlick { PERIOD } else { self }
    }

    /// This tyre's at `wetness` (0..1).
    #[must_use]
    pub fn at(self, wetness: f64) -> Self {
        Self { level: self.level + (WET.level - self.level) * wetness, fade_ms: self.fade_ms + (WET.fade_ms - self.fade_ms) * wetness }
    }

    /// The share of its peak grip left at a sliding speed `slide_ms` and `theta` times the peak's slip: 1 up to the peak.
    #[must_use]
    pub fn share(self, slide_ms: f64, theta: f64) -> f64 {
        if theta <= 1.0 {
            return 1.0;
        }
        let past = 1.0 - 1.0 / theta;
        self.level + (1.0 - self.level) * det64::exp(-slide_ms * past * past / self.fade_ms)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::CarPhysicsConfig;

    #[test]
    fn the_grip_leaves_its_peak_without_a_step_or_a_kink() {
        for kind in [SLICK, ROAD, PERIOD, WET] {
            for v in [2.0, 20.0, 60.0] {
                assert_eq!((kind.share(v, 0.5), kind.share(v, 1.0)), (1.0, 1.0));
                assert!(1.0 - kind.share(v, 1.0 + 1e-6) < 1e-9 * v);
                assert!(1.0 - kind.share(v, 1.001) < 1e-5 * v);
            }
        }
    }

    #[test]
    fn faster_sliding_and_more_slip_never_grip_more() {
        for kind in [SLICK, ROAD, PERIOD, WET, SLICK.at(0.5)] {
            for v in 0..60 {
                for th in 10..60 {
                    let (v, th) = (f64::from(v), f64::from(th) * 0.1);
                    let here = kind.share(v, th);
                    assert!(kind.share(v + 1.0, th) <= here && kind.share(v, th + 0.1) <= here && here >= kind.level);
                }
            }
        }
    }

    #[test]
    fn the_law_is_what_was_measured() {
        // The racing and the road compound at a slip ratio of 0.287 and 8 m/s, three times their peak's
        let at = |s: Slide| s.share(8.0, 3.1);
        assert!((at(SLICK) - 0.75).abs() < 0.06, "{}", at(SLICK));
        assert!((at(ROAD) - 0.93).abs() < 0.04, "{}", at(ROAD));
        // A road tyre locked at 32, 64 and 100 km/h: above the trailer's highest, and below the tyres of the 1970s
        for (kmh, trailer) in [(32.0, 0.82), (64.0, 0.61), (100.0, 0.65)] {
            let locked = ROAD.share(kmh / 3.6, 1000.0);
            assert!(locked > trailer && locked < 0.88, "{kmh} km/h: {locked}");
        }
        // And over a stop from 100 km/h (the road covered goes with the speed) what whole cars lose, or a little more
        let (dv, n) = (0.1, 278);
        let (kept, all) = (0..n).fold((0.0, 0.0), |(s, w), i| {
            let v = (f64::from(i) + 0.5) * dv;
            (s + v * ROAD.share(v, 1000.0), w + v)
        });
        assert!((0.77..0.87).contains(&(kept / all)), "{}", kept / all);
        // The old ones at 13 m/s, sideways on and locked
        assert!((PERIOD.share(13.0, 1000.0) - 0.905).abs() < 0.04);
        // Any tyre at 13 m/s on a wet road, locked and at 45°
        assert!((WET.share(13.0, 1000.0) - 0.65).abs() < 0.04);
        assert!((WET.share(13.0 * 0.707, 5.0) - 0.80).abs() < 0.05, "{}", WET.share(13.0 * 0.707, 5.0));
    }

    #[test]
    fn a_compound_slides_as_the_rubber_it_is() {
        let car = CarPhysicsConfig::amg_gt3();
        let named = |n: &str| car.tyre_compounds.iter().find(|(k, _)| format!("{k:?}").contains(n)).unwrap().1.clone();
        // A race car's slicks, and its rain tyres where the road is dry
        for n in ["Medium", "Intermediate", "Wet"] {
            assert_eq!(Slide::dry(&named(n)), SLICK, "{n}");
        }
        // Grooves worked at a slick's temperatures, or a road tyre's small heat capacity and grip
        let mut t = named("Wet");
        t.wet_traits.as_mut().unwrap().temp_shift_c = 0.0;
        assert_eq!(Slide::dry(&t), ROAD);
        let mut t = named("Medium");
        (t.thermal_data.surface_heat_capacity, t.model_data.dy0) = (1200.0, 1.2);
        assert_eq!(Slide::dry(&t), ROAD);
        // Which on a racing car's cross-ply is a period tyre's; its slicks stay slicks
        for c in TyreConstruction::ALL {
            let old = c == TyreConstruction::BiasSlick;
            assert_eq!((ROAD.built(c), SLICK.built(c)), (if old { PERIOD } else { ROAD }, SLICK));
        }
        // And any of them on standing water
        for s in [SLICK, ROAD, PERIOD] {
            assert_eq!((s.at(0.0), s.at(1.0)), (s, WET));
        }
    }
}
