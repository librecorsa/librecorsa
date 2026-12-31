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
//! The heat that stays in the tread (its skin and bulk, `tyre_flash_thermal`, `thermal_v4`) comes on top. A locked wheel
//! rubs on one spot and gets hotter still: the locked figures below were measured with that heat in them, and the
//! slick's level is stated with it, so nothing adds it here.
//!
//! `L`, the share left at speed, and `v_fade` are a matter of the rubber and the road ([`Slide`]). A slick has a level
//! along its wheel and one across it, and a slip between the two keeps the level between, by the square of the share of
//! the slip that is across (so it has no step and no kink in the slip's direction). Along the wheel it has two, locked
//! and turning: a turning wheel brings fresh rubber into the patch, a locked one rubs one spot. Between those by the
//! share of fresh rubber, the wheel's surface speed against that speed plus the sliding speed: none for a locked wheel,
//! all of it for one rolling free, and no step or kink as a wheel locks or spins up:
//!
//! - a racing slick's, [`SLICK`], along: E. Fina, "The friction of racing tyres", PhD thesis, University of Surrey, 2016,
//!   fig. 5.4.3 b: a racing compound on a circuit's surface, both measured, in a model of the patch. The force is down to
//!   0.75 of its peak at 8 m/s of sliding and still falling. P. Haney's race tyre text has 30 % gone "within a few
//!   degrees". A tread block of a racing compound at 27 m/s keeps 0.74 (arXiv 2602.22078, theory).
//! - and along a slick that still turns, 0.76, [derived]: no direct figure of a slick exists. A rear tyre of a Ferrari
//!   GT car (not said to be a slick), sliding from a start, goes flat at 0.76 to 0.84 of its peak: F. Farroni, PhD thesis,
//!   University of Naples, 2014, fig. 2.24a. With Fina's slick above, the best single value is about 0.76, 0.65 to 0.87
//!   believable. Turning keeps more than locked: an aircraft tyre keeps 1.3 to 1.55 times as much at the same sliding
//!   speed (NASA TM X-72805, 1976, figs. 8 and 11). Whole stops with locked slicks keep 0.66 to 0.76, which the 0.70
//!   along a locked one does.
//! - and across, 0.84, chosen: the top of what real slicks allow. The two spins below fit 0.76 best and allow 0.67 to
//!   0.84; 0.87 fits them about eight times worse than 0.80. A semi-slick, an analogue, allows it too: a Toyo Proxes
//!   R888R 195/50 R16 in F. Farroni, A. Sammartino, S. Sorrentino, H. Olsson and M. Furlan, "Tire Performance
//!   Evaluation: Comparing Indoor Test Bench and Outdoor Model-Based Vehicle Testing Methodologies", MegaRide and
//!   Calspan, 2024, figs. 11 and 12: sideways on a belt 0.95, 0.87, 0.82 and 0.78 of its peak at 10°, 15°, 20° and 25°,
//!   about 0.93 at 20° on tarmac, and 0.75 along at 30 % slip.
//!   (A newer measurement of a slick goes here, with its reference and its own check.)
//! - a road tyre's, [`ROAD`]: it falls later than a slick and on to much the same share. The same thesis's road compound
//!   keeps 0.93 at 8 m/s. Locked, a car tyre of 2010 on two dry asphalts keeps 0.74 to 0.82 at 32 km/h, 0.60 at 64 (so do
//!   two others) and 0.58 to 0.65 at 100 (TRL PPR 496). That is one trailer on one test track, and whole cars lose less:
//!   20 late ones stop about 12 % harder with ABS than with their wheels locked (SAE 2023-01-0616), which puts the locked
//!   share at 0.82 to 0.87 over a stop. The law lies between the two: 0.84, 0.77 and 0.73, and 0.78 over a stop from 100.
//! - a period one's, [`PERIOD`]: car tyres of the 1960s and 70s fell less. TRB Research Record 621 (1976), fig. 5, at
//!   13 m/s: 0.93 of the peak sideways on, 0.88 with the wheel locked; a car of 1964 kept 0.82 locked, much the same at
//!   any speed (Texas Transportation Institute, Research Report 163-2F, 1974).
//! - any tyre's on a wet road, [`WET`]: the same TRB tests on wet concrete at 13 m/s: 0.80 of the peak at 45°, 0.67 at 90°,
//!   0.63 with the wheel locked. The tyre of 2010 on two wet asphalts, locked: 0.64 to 0.67 at 32 km/h, 0.49 to 0.52 at
//!   100; the law's 0.73 and 0.61 keep the same distance from it as on a dry road. No rain tyre's figures were found.
//!
//! Past 15° of slip a racing slick's side force was found measured once: two spins of Dallara AV-21 cars on slicks at
//! 200 to 230 km/h (RACECAR dataset, arXiv 2306.03252, Las Vegas Motor Speedway, January 2022). The rear axle's side
//! force against its peak in the same slide, worked out here from the cars' logged motion: 0.89 ± 0.06 at 10°,
//! 0.85 ± 0.07 at 15°, 0.76 ± 0.09 at 20°, 0.66 ± 0.11 at 25°, the tyres probably cold. It fits a level of 0.76 best,
//! 0.67 to 0.84 believable, so it can't tell 0.75 from 0.80 and speaks against 0.87. Each of the slick's levels is good
//! to about ± 0.08.

use lc_math::det64;

use crate::config::TyresCompoundData;
use crate::v4::belt::TyreConstruction;

/// Sliding speed (m/s) over which a slick's kinetic breakaway baseline ramps in from rest, keeping static equilibrium
/// (`slide_ms == 0`) at `1.0` while eliminating the flat low-speed post-peak shelf at 40–60 km/h.
const FLOOR_ONSET_MS: f64 = 1.0;

/// A tyre's grip once it slides.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slide {
    /// The share of its peak grip it keeps sliding at speed along its wheel, locked.
    pub level: f64,
    /// And along it while the wheel still turns ([`Slide::turning`]).
    pub level_turning: f64,
    /// And across it: sideways.
    pub level_across: f64,
    /// The sliding speed over which it falls to that (m/s).
    pub fade_ms: f64,
    /// Minimum effective kinetic-breakaway decay speed (m/s) once the patch slides past its peak, ramped in smoothly
    /// from zero sliding speed and combined in quadrature with `slide_ms` so low-speed slides (40–60 km/h) break away
    /// progressively while high-speed slides remain governed by `slide_ms`.
    pub floor_ms: f64,
}

/// A racing slick (and a rain tyre on a dry road).
pub const SLICK: Slide = Slide { level: 0.70, level_turning: 0.76, level_across: 0.84, fade_ms: 3.0, floor_ms: 8.0 };
/// A road tyre, on a dry road. The source measured a share of the real peak: while the curve overshot by 2.6 % on the
/// road cars, 0.72 of μ was 0.70 of that peak, and it peaks at μ now.
pub const ROAD: Slide = Slide { level: 0.70, level_turning: 0.70, level_across: 0.70, fade_ms: 12.0, floor_ms: 0.0 };
/// A tyre of the 1960s and 70s with a road tyre's rubber, on a dry road.
pub const PERIOD: Slide = Slide { level: 0.87, level_turning: 0.87, level_across: 0.87, fade_ms: 3.0, floor_ms: 0.0 };
/// Any tyre, on a wet road.
pub const WET: Slide = Slide { level: 0.60, level_turning: 0.60, level_across: 0.60, fade_ms: 8.0, floor_ms: 0.0 };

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
        Self {
            level: self.level + (WET.level - self.level) * wetness,
            level_turning: self.level_turning + (WET.level_turning - self.level_turning) * wetness,
            level_across: self.level_across + (WET.level_across - self.level_across) * wetness,
            fade_ms: self.fade_ms + (WET.fade_ms - self.fade_ms) * wetness,
            floor_ms: self.floor_ms + (WET.floor_ms - self.floor_ms) * wetness,
        }
    }

    /// This tyre's on a wheel whose surface runs at `surface_ms` while its patch slides at `slide_ms`: the level along it,
    /// in [`Slide::level`], between locked and turning by the share of fresh rubber.
    #[must_use]
    pub fn turning(self, surface_ms: f64, slide_ms: f64) -> Self {
        let surface = surface_ms.abs();
        let fresh = if surface > 0.0 { surface / (surface + slide_ms) } else { 0.0 };
        Self { level: self.level + (self.level_turning - self.level) * fresh, ..self }
    }

    /// This tyre's for a slip `across2` of whose square is across the wheel (0 locked or spinning, 1 sideways): the
    /// level between the two, in [`Slide::level`].
    #[must_use]
    pub fn toward(self, across2: f64) -> Self {
        Self { level: self.level + (self.level_across - self.level) * across2, ..self }
    }

    /// The share of its peak grip left at a sliding speed `slide_ms` and `theta` times the peak's slip: 1 up to the peak.
    #[must_use]
    pub fn share(self, slide_ms: f64, theta: f64) -> f64 {
        if theta <= 1.0 {
            return 1.0;
        }
        let past = 1.0 - 1.0 / theta;
        let v = slide_ms.max(0.0);
        let v_eff = if self.floor_ms > 0.0 && v > 0.0 {
            let base = self.floor_ms * v / (v + FLOOR_ONSET_MS);
            det64::hypot(v, base)
        } else {
            v
        };
        self.level + (1.0 - self.level) * det64::exp(-v_eff * past * past / self.fade_ms)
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
            // A wheel that stands, and ones that turn: the level follows the sliding speed too
            for surface in [0.0, 5.0, 30.0, 90.0] {
                let share = |v: f64, th: f64| kind.turning(surface, v).share(v, th);
                for v in 0..60 {
                    for th in 10..60 {
                        let (v, th) = (f64::from(v), f64::from(th) * 0.1);
                        let here = share(v, th);
                        assert!(share(v + 1.0, th) <= here && share(v, th + 0.1) <= here && here >= kind.level);
                    }
                }
            }
        }
    }

    /// Locked is what it was; turning keeps more at the same sliding speed, up to its own level, on a dry slick only.
    #[test]
    fn a_turning_slick_keeps_more_than_a_locked_one_at_the_same_sliding_speed() {
        for v in [2.0, 8.0, 30.0] {
            assert_eq!(SLICK.turning(0.0, v).share(v, 1e4), SLICK.share(v, 1e4), "{v} m/s: a locked wheel");
            let (locked, turning) = (SLICK.turning(0.0, v).share(v, 8.0), SLICK.turning(v, v).share(v, 8.0));
            assert!(turning > locked, "{v} m/s: {turning} turning, {locked} locked");
            assert_eq!(SLICK.turning(v, v).level, 0.73, "{v} m/s: half the rubber fresh");
            assert!((SLICK.turning(1e9, v).level - 0.76).abs() < 1e-6 && SLICK.turning(1e9, v).level <= 0.76);
        }
        assert_eq!((SLICK.turning(0.0, 0.0).level, SLICK.turning(30.0, 0.0).level), (0.70, 0.76));
        for kind in [ROAD, PERIOD, WET] {
            assert_eq!(kind.turning(30.0, 8.0), kind);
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

    #[test]
    fn a_slick_breaks_away_progressively_at_low_speed_without_breaking_high_speed() {
        // 40 km/h (11.11 m/s) at 2x and 3x peak (~6.3 deg peak -> v_slide ~ 2.4 and 3.5 m/s): drops clearly below 0.94 / 0.90
        let across = SLICK.toward(1.0);
        let at_2x_40 = across.share(2.4, 2.0);
        let at_3x_40 = across.share(3.5, 3.0);
        assert!((0.90..0.94).contains(&at_2x_40), "40 km/h 2x: {at_2x_40}");
        assert!((0.86..0.90).contains(&at_3x_40), "40 km/h 3x: {at_3x_40}");
        // 126 km/h (35 m/s) at 2x peak (v_slide ~ 7.5 m/s) stays close to 0.90
        let at_2x_126 = across.share(7.5, 2.0);
        assert!((0.88..0.92).contains(&at_2x_126), "126 km/h 2x: {at_2x_126}");
        // Static equilibrium at zero sliding speed still holds 1.0
        assert_eq!(across.share(0.0, 3.0), 1.0);
    }
}
