//! Causal diff against the locked fixtures: exact self-diffs, and a perturbed
//! copy located at the right frame, car, stage and channel.

use std::path::PathBuf;

use lc_oracle::{DiffError, Lcv3Trace, Stage, Tolerance, diff_traces};

fn load(name: &str) -> Lcv3Trace {
    Lcv3Trace::from_file(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests/oracle-fixtures").join(name)).unwrap()
}

const FILES: [&str; 4] = ["ai_race_contact.lcv3", "gt3_valencia_motec.lcv3", "lc26_standing_aero.lcv3", "wet_aquaplaning.lcv3"];

#[test]
fn every_fixture_self_diffs_to_zero() {
    for f in FILES {
        let t = load(f);
        let r = diff_traces(&t, &t.clone(), Tolerance::default()).unwrap();
        assert_eq!(r.channels.len(), 84, "{f}");
        for c in &r.channels {
            assert_eq!((c.max_abs_err, c.max_rel_err, c.failures), (0.0, 0.0, 0), "{f} {}", c.channel);
        }
        assert!(r.passed() && r.first_divergence.is_none(), "{f}");
        println!("self-diff {f}: 84/84 channels max_abs_err=0 max_rel_err=0");
    }
}

/// Adds a relative 1e-4 (at least 1e-4 absolute) to one element.
fn perturb(t: &mut Lcv3Trace, frame: usize, car: usize, channel: &str) -> (f64, f64) {
    let k = t.index(frame, car, t.channel_index(channel).unwrap());
    let e = t.data[k];
    t.data[k] = e + 1e-4 * e.abs().max(1.0);
    (e, t.data[k])
}

#[test]
fn slip_perturbation_is_located_before_body_kinematics() {
    let expected = load("ai_race_contact.lcv3");
    assert_eq!(expected.header.car_count, 8);

    // Same frame: pos_x on cars 0 and 3 (lower channel index), lf_slip_ratio
    // on car 3. The causal order names the slip.
    let mut actual = expected.clone();
    perturb(&mut actual, 400, 0, "pos_x");
    perturb(&mut actual, 400, 3, "pos_x");
    let (e, a) = perturb(&mut actual, 400, 3, "lf_slip_ratio");
    let r = diff_traces(&expected, &actual, Tolerance::default()).unwrap();
    let d = r.first_divergence.clone().unwrap();
    println!("first divergence: {d:?}");
    assert_eq!((d.frame, d.car, d.stage, d.channel.as_str()), (400, 3, Stage::Slip, "lf_slip_ratio"));
    assert_eq!((d.expected.to_bits(), d.actual.to_bits()), (e.to_bits(), a.to_bits()));
    let failures = |name: &str| r.channels.iter().find(|c| c.channel == name).unwrap().failures;
    assert_eq!((failures("pos_x"), failures("lf_slip_ratio")), (2, 1), "both perturbations register");
    assert_eq!(r.channels.iter().map(|c| c.failures).sum::<u64>(), 3);
    let slip = r.channels.iter().find(|c| c.channel == "lf_slip_ratio").unwrap();
    assert_eq!(slip.max_abs_err, (a - e).abs());

    // Stage before car: the slip on car 5 beats pos_x on car 2.
    let mut actual = expected.clone();
    perturb(&mut actual, 400, 2, "pos_x");
    perturb(&mut actual, 400, 5, "lf_slip_ratio");
    let d = diff_traces(&expected, &actual, Tolerance::default()).unwrap().first_divergence.unwrap();
    assert_eq!((d.frame, d.car, d.stage, d.channel.as_str()), (400, 5, Stage::Slip, "lf_slip_ratio"));

    // Frame before stage: pos_x one frame earlier wins.
    let mut actual = expected.clone();
    perturb(&mut actual, 399, 3, "pos_x");
    perturb(&mut actual, 400, 3, "lf_slip_ratio");
    let d = diff_traces(&expected, &actual, Tolerance::default()).unwrap().first_divergence.unwrap();
    assert_eq!((d.frame, d.car, d.stage, d.channel.as_str()), (399, 3, Stage::BodyKinematics, "pos_x"));

    // Inside the tolerance band: no divergence, error still reported.
    let mut actual = expected.clone();
    let k = actual.index(10, 0, actual.channel_index("lf_slip_ratio").unwrap());
    actual.data[k] += 1e-7;
    let r = diff_traces(&expected, &actual, Tolerance::default()).unwrap();
    assert!(r.passed());
    assert!(r.channels.iter().any(|c| c.channel == "lf_slip_ratio" && c.max_abs_err > 0.0 && c.failures == 0));
}

#[test]
fn mismatched_traces_are_errors() {
    let a = load("gt3_valencia_motec.lcv3");
    let b = load("wet_aquaplaning.lcv3");
    assert!(matches!(diff_traces(&a, &b, Tolerance::default()), Err(DiffError::ShapeMismatch { .. })));
    let mut c = a.clone();
    c.header.channels.swap(7, 8);
    assert!(matches!(diff_traces(&a, &c, Tolerance::default()), Err(DiffError::ChannelMismatch { .. })));
    let bad = Tolerance { abs: f64::NAN, rel: 1e-5 };
    assert!(matches!(diff_traces(&a, &a, bad), Err(DiffError::BadTolerance(_))));
    let mut u = a.clone();
    u.header.channels[0] = "mystery".into();
    assert!(matches!(diff_traces(&u, &u, Tolerance::default()), Err(DiffError::UnknownChannel(_))));
}

#[test]
fn in_memory_faults_are_errors_not_passes() {
    let a = load("ai_race_contact.lcv3");
    let k = a.index(300, 6, a.channel_index("lf_fy_n").unwrap());
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let mut b = a.clone();
        b.data[k] = bad;
        match diff_traces(&a, &b, Tolerance::default()) {
            Err(DiffError::NonFinite { which, frame, car, channel, .. }) => {
                assert_eq!((which, frame, car, channel.as_str()), ("actual", 300, 6, "lf_fy_n"));
            }
            other => panic!("{bad}: {other:?}"),
        }
        assert!(matches!(diff_traces(&b, &a, Tolerance::default()), Err(DiffError::NonFinite { which: "expected", .. })));
    }
    let mut short = a.clone();
    short.data.pop();
    assert!(matches!(diff_traces(&a, &short, Tolerance::default()), Err(DiffError::Malformed { which: "actual", .. })));
    let mut miscounted = a.clone();
    miscounted.header.channel_count = 83;
    assert!(matches!(diff_traces(&miscounted, &a, Tolerance::default()), Err(DiffError::Malformed { which: "expected", .. })));
}
