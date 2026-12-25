//! Comparing Rust outputs with the TS's: to the bit on paths of basic IEEE
//! operations, within 2 ulp or 1e-12 relative on paths through a
//! transcendental (correctly rounded here, fdlibm's in V8), tallied per module.

use std::collections::BTreeMap;

use super::hex_f64;

/// One module's tally.
#[derive(Default)]
pub struct Tally {
    pub cases: usize,
    pub values: usize,
    pub exact: usize,
    pub trans_values: usize,
    pub worst_ulp: u64,
    pub worst_rel: f64,
    /// Where the worst ulp difference is.
    pub worst_at: String,
    /// Values that passed only under the kinematics rule (`fk`), and the
    /// worst of them against max(|TS|, 1e-3).
    pub kin_values: usize,
    pub kin_worst_scaled: f64,
    pub kin_worst_at: String,
}

/// `x`'s place on the line of doubles, ±0 together.
fn ordered(x: f64) -> i128 {
    let b = x.to_bits() as i64;
    i128::from(if b < 0 { i64::MIN.wrapping_sub(b) } else { b })
}

#[must_use]
pub fn ulps(a: f64, b: f64) -> u64 {
    u64::try_from((ordered(a) - ordered(b)).unsigned_abs()).unwrap_or(u64::MAX)
}

/// An output's out-of-tolerance differences: count, worst absolute, worst ulp,
/// worst relative, where.
pub type Survey = BTreeMap<String, (usize, f64, u64, f64, String)>;

#[derive(Default)]
pub struct Check {
    pub tallies: BTreeMap<&'static str, Tally>,
    pub module: &'static str,
    pub ctx: String,
    /// With `LC_PARITY_SURVEY` set: out-of-tolerance differences per module and
    /// output (count, worst absolute, worst ulp, worst relative, where), printed
    /// by `report`, which then fails.
    pub survey: Option<Survey>,
}

impl Check {
    /// Starts a case of `module`, `ctx` naming it in failures.
    pub fn case(&mut self, module: &'static str, ctx: &str) {
        self.module = module;
        self.ctx = ctx.to_string();
        self.tallies.entry(module).or_default().cases += 1;
    }

    /// `got` against the TS's `want`: to the bit, or with `trans` within the tolerance.
    pub fn f(&mut self, what: &str, got: f64, want: f64, trans: bool) {
        let t = self.tallies.entry(self.module).or_default();
        t.values += 1;
        if trans {
            t.trans_values += 1;
        }
        if got.to_bits() == want.to_bits() || (got.is_nan() && want.is_nan()) {
            t.exact += 1;
            return;
        }
        let ctx = &self.ctx;
        assert!(trans, "{ctx} {what}: Rust {got:e} ({:016x}), TS {want:e} ({:016x}) on an exact path", got.to_bits(), want.to_bits());
        assert!(got.is_finite() && want.is_finite(), "{ctx} {what}: Rust {got:e}, TS {want:e}");
        let u = ulps(got, want);
        let rel = (got - want).abs() / got.abs().max(want.abs());
        if let Some(survey) = self.survey.as_mut() {
            if u > 2 && rel > 1e-12 {
                let field: String = what.trim_end_matches(|ch: char| ch.is_ascii_digit() || ch == '[' || ch == ']').to_string();
                let e = survey.entry(format!("{} {field}", self.module)).or_insert((0, 0.0, 0, 0.0, String::new()));
                e.0 += 1;
                let abs = (got - want).abs();
                if abs > e.1 {
                    e.1 = abs;
                    e.4 = format!("{ctx}: Rust {got:e}, TS {want:e}");
                }
                e.2 = e.2.max(u);
                e.3 = e.3.max(rel);
                return;
            }
        }
        assert!(u <= 2 || rel <= 1e-12, "{ctx} {what}: Rust {got:e}, TS {want:e}: {u} ulp, {rel:e} relative");
        if u > t.worst_ulp {
            t.worst_ulp = u;
            t.worst_at = format!("{ctx} {what}: {want:e}");
        }
        t.worst_rel = t.worst_rel.max(rel);
    }

    /// A kinematics output: as `f` on a transcendental path, or within 1e-11
    /// of max(|TS|, 1e-3). The 129-knot bump table is solved by Newton steps
    /// and closures through sin/cos/asin/atan2/acos; the correctly rounded
    /// ones move its knots by a few ulp against V8's, which cancellation then
    /// shows at full scale in numerically-zero angles (±1e-16 rad at static
    /// ride height) and per-bump slopes near a singular tie-rod lever.
    pub fn fk(&mut self, what: &str, got: f64, want: f64) {
        let u = ulps(got, want);
        let rel = (got - want).abs() / got.abs().max(want.abs());
        let scaled = (got - want).abs() / want.abs().max(1e-3);
        if got.to_bits() == want.to_bits() || u <= 2 || rel <= 1e-12 || !got.is_finite() || !want.is_finite() || scaled > 1e-11 {
            self.f(what, got, want, true);
            return;
        }
        let t = self.tallies.entry(self.module).or_default();
        t.values += 1;
        t.trans_values += 1;
        t.kin_values += 1;
        if scaled > t.kin_worst_scaled {
            t.kin_worst_scaled = scaled;
            t.kin_worst_at = format!("{} {what}: Rust {got:e}, TS {want:e}", self.ctx);
        }
    }

    /// `f` against a hex field.
    pub fn h(&mut self, what: &str, got: f64, want: &str, trans: bool) {
        self.f(what, got, hex_f64(want), trans);
    }

    pub fn all(&mut self, what: &str, got: &[f64], want: &[f64], trans: bool) {
        assert_eq!(got.len(), want.len(), "{} {what}: count", self.ctx);
        for (i, (g, w)) in got.iter().zip(want).enumerate() {
            self.f(&format!("{what}[{i}]"), *g, *w, trans);
        }
    }

    pub fn same<T: PartialEq + std::fmt::Debug>(&mut self, what: &str, got: T, want: T) {
        assert_eq!(got, want, "{} {what}", self.ctx);
        let t = self.tallies.entry(self.module).or_default();
        t.values += 1;
        t.exact += 1;
    }

    /// Prints each module's tally; returns the cases per module.
    pub fn report(&self) -> BTreeMap<&'static str, usize> {
        for (m, t) in &self.tallies {
            println!(
                "{m}: {} cases, {} values, {} bit-exact; {} on transcendental paths, worst {} ulp / {:.3e} relative ({})",
                t.cases,
                t.values,
                t.exact,
                t.trans_values,
                t.worst_ulp,
                t.worst_rel,
                if t.worst_at.is_empty() { "-" } else { &t.worst_at }
            );
            if t.kin_values > 0 {
                println!(
                    "{m}: {} values within the kinematics rule only, worst {:.3e} of max(|TS|, 1e-3) ({})",
                    t.kin_values, t.kin_worst_scaled, t.kin_worst_at
                );
            }
        }
        if let Some(survey) = &self.survey {
            for (k, (n, abs, u, rel, at)) in survey {
                println!("OUT OF TOLERANCE {k}: {n} values, worst {abs:e} absolute, {u} ulp, {rel:e} relative ({at})");
            }
            assert!(survey.is_empty(), "{} outputs out of tolerance", survey.len());
        }
        self.tallies.iter().map(|(m, t)| (*m, t.cases)).collect()
    }
}
