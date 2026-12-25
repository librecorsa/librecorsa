//! Criterion benchmarks for the Physics V4 2 kHz kernels: one call each, as the
//! substep makes it. Run: `cargo bench -p lc-sim --bench v4_kernels`.

use std::hint::black_box;

use criterion::{criterion_group, criterion_main, Criterion};
use lc_math::Vec3;
use lc_sim::kernels::driveline::{
    DiffInputs, DiffState, SalisburyDiff, SalisburyParams, TorsionalParams, TorsionalState, TorsionalStepper,
};
use lc_sim::kernels::inerter::{AxleInputs, AxleState, CornerParams, Damper4Way, HeaveAxle, Packer};
use lc_sim::kernels::kinematics::{samples, DoubleWishbone, MultiLink, MultiLinkPose};
use lc_sim::kernels::relaxation::{ContactSlipLag, RelaxationLengths, SlipTargets};
use lc_sim::kernels::SUBSTEP_DT_S;

const DT: f64 = SUBSTEP_DT_S;

fn kinematics(c: &mut Criterion) {
    let dw = DoubleWishbone::new(samples::GT3_FRONT).expect("geometry");
    let theta = dw.lca_angle_for_lbj_rise(0.012).expect("reach");
    c.bench_function("kinematics/double_wishbone_solve", |b| {
        b.iter(|| dw.solve(black_box(theta), black_box(0.004), black_box(0.33)))
    });
    c.bench_function("kinematics/lca_angle_for_lbj_rise", |b| {
        b.iter(|| dw.lca_angle_for_lbj_rise(black_box(0.012)))
    });
    let ml = MultiLink::new(samples::FIVE_LINK_REAR);
    let mut pose = MultiLinkPose::STATIC;
    let mut y = 0.0f64;
    let mut dir = 1.0f64;
    c.bench_function("kinematics/five_link_newton_3iter", |b| {
        b.iter(|| {
            // 1 m/s of wheel travel at 2 kHz, bouncing within ±50 mm.
            y += dir * 0.0005;
            if y.abs() >= 0.05 {
                dir = -dir;
            }
            ml.solve(&mut pose, black_box(y));
        })
    });
    black_box(pose);
}

fn inerter(c: &mut Criterion) {
    let damper = Damper4Way {
        bump_slow: 6_000.0,
        bump_fast: 2_500.0,
        bump_knee_ms: 0.05,
        rebound_slow: 9_000.0,
        rebound_fast: 3_500.0,
        rebound_knee_ms: 0.05,
    };
    let corner = CornerParams {
        unsprung_kg: 22.0,
        spring_k: 2.0e5,
        tyre_k: 3.0e5,
        damper,
        packer: Packer { gap_m: 0.02, k: 5.0e5, c: 1.5e4 },
    };
    let axle = HeaveAxle { corners: [corner, corner], inertance_kg: 45.0 };
    let mut st = AxleState { x: [0.025, 0.01], v: [0.3, -0.2] };
    let inp = AxleInputs { road_m: [0.003, -0.002], force_n: [0.0; 2] };
    c.bench_function("inerter/axle_step", |b| b.iter(|| axle.step(&mut st, black_box(&inp), DT)));
    black_box(st);
}

fn driveline(c: &mut Criterion) {
    let p = TorsionalParams {
        i_eng: 0.08,
        i_gb: 0.035,
        k_nm_per_rad: TorsionalParams::stiffness_for_frequency(0.08, 0.035, 294.7),
        c_nms_per_rad: 2.0,
    };
    let stp = TorsionalStepper::new(p, DT);
    let mut st = TorsionalState { omega_eng: 900.0, omega_gb: 899.0, twist_rad: 0.002 };
    c.bench_function("driveline/torsional_cn_step", |b| {
        b.iter(|| stp.step(&mut st, black_box(400.0), black_box(-380.0)))
    });
    let diff = SalisburyDiff::new(SalisburyParams {
        preload_nm: 40.0,
        mu_eff: 0.12,
        n_faces: 12.0,
        r_eff_m: 0.045,
        r_ramp_m: 0.05,
        ramp_power_deg: 45.0,
        ramp_coast_deg: 60.0,
        i_left: 1.2,
        i_right: 1.2,
    });
    let mut ds = DiffState { omega_left: 101.0, omega_right: 100.0 };
    let inp = DiffInputs { t_in: 900.0, t_ext_left: -300.0, t_ext_right: -500.0, t_active_clamp: 0.0 };
    c.bench_function("driveline/salisbury_step", |b| b.iter(|| diff.step(&mut ds, black_box(&inp), DT)));
    black_box((st, ds));
}

fn relaxation(c: &mut Criterion) {
    let lengths = [RelaxationLengths { sigma_long_m: 0.15, sigma_lat_m: 0.35 }; 4];
    let targets = SlipTargets {
        slip_long_ss: [0.04, 0.05, 0.08, 0.07],
        slip_lat_ss: [0.03, -0.02, 0.025, -0.015],
        v_reg_ms: [100.0, 99.0, 101.0, 100.5],
    };
    let mut lag = ContactSlipLag::default();
    c.bench_function("relaxation/four_corner_step", |b| {
        b.iter(|| lag.step(black_box(&targets), &lengths, DT))
    });
    black_box((lag, Vec3::ZERO));
}

criterion_group!(v4_kernels, kinematics, inerter, driveline, relaxation);
criterion_main!(v4_kernels);
