//! The LCS4 setup wire against `setup-wire.ts` and `clampChassisSetup`
//! (`tests/oracle/setup_wire_ts.txt`): the header constants and field-order
//! hash, every field's name, range, step and default; the clamp of each field
//! at step ties, a ulp either side, f32-widened values, ±0, ±∞, NaN, the
//! anti-roll bar's detach value and huge values; wires the TS encoded,
//! byte for byte, and what it decoded from them and from wires of arbitrary
//! f32 values; and malformed wires refused for the reason the TS refused them.

mod common;

use common::{hex_bytes, hex_f64, oracle};
use lc_sim::setup_wire::{
    ARB_DETACHED_PCT, CHASSIS_LIMITS, ChassisSetup, SETUP_WIRE_BYTES, SETUP_WIRE_FIELD_COUNT, SETUP_WIRE_FIELDS, SETUP_WIRE_FIELDS_HASH,
    SETUP_WIRE_HEADER_BYTES, SETUP_WIRE_MAGIC, SETUP_WIRE_VERSION, SetupWireError, clamp_field, decode_chassis_setup_wire,
    encode_chassis_setup_wire, encode_chassis_setup_wire_array,
};

fn values(f: &[&str]) -> [f64; SETUP_WIRE_FIELD_COUNT] {
    let v: Vec<f64> = f.iter().map(|h| hex_f64(h)).collect();
    v.try_into().unwrap()
}

fn same_setup(ctx: &str, got: &ChassisSetup, want: &[f64; SETUP_WIRE_FIELD_COUNT]) {
    for (i, (g, w)) in got.to_array().iter().zip(want).enumerate() {
        assert_eq!(g.to_bits(), w.to_bits(), "{ctx}: {} Rust {g:e}, TS {w:e}", SETUP_WIRE_FIELDS[i]);
    }
}

/// The TS verdict a Rust error stands for.
fn verdict(r: &Result<ChassisSetup, SetupWireError>) -> &'static str {
    match r {
        Ok(_) => "ok",
        Err(SetupWireError::ShortHeader { .. }) => "R:header",
        Err(SetupWireError::BadMagic(_)) => "T:magic",
        Err(SetupWireError::BadVersion(_)) => "T:version",
        Err(SetupWireError::BadFieldCount(_)) => "T:count",
        Err(SetupWireError::BadFieldHash(_)) => "T:hash",
        Err(SetupWireError::ReservedNotZero(_)) => "T:reserved",
        Err(SetupWireError::ShortBody { .. }) => "R:body",
        Err(SetupWireError::OutputTooSmall { .. }) => "R:output",
    }
}

#[test]
fn setup_wire_matches_the_ts() {
    let text = oracle("setup_wire_ts.txt");
    let (mut fields, mut clamps, mut encoded, mut decoded, mut malformed) = (0, 0, 0, 0, 0);
    let mut base = Vec::new();
    for l in text.lines().filter(|l| !l.starts_with('#')) {
        let f: Vec<&str> = l.split(' ').collect();
        match f[0] {
            "magic" => {
                assert_eq!(f[1].parse::<u32>().unwrap(), SETUP_WIRE_MAGIC);
                assert_eq!(f[3].parse::<u16>().unwrap(), SETUP_WIRE_VERSION);
                assert_eq!(f[5].parse::<usize>().unwrap(), SETUP_WIRE_HEADER_BYTES);
                assert_eq!(f[7].parse::<usize>().unwrap(), SETUP_WIRE_BYTES);
                assert_eq!(f[9].parse::<u32>().unwrap(), SETUP_WIRE_FIELDS_HASH);
                assert_eq!(SETUP_WIRE_FIELDS_HASH, 0xdfae_2231);
                assert_eq!(hex_f64(f[11]).to_bits(), ARB_DETACHED_PCT.to_bits());
            }
            "f" => {
                let i: usize = f[1].parse().unwrap();
                assert_eq!(SETUP_WIRE_FIELDS[i], f[2], "field {i}");
                let r = CHASSIS_LIMITS[i];
                for (k, (got, h)) in [r.min, r.max, r.step].iter().zip(&f[3..6]).enumerate() {
                    assert_eq!(got.to_bits(), hex_f64(h).to_bits(), "{} limit {k}", f[2]);
                }
                assert_eq!(ChassisSetup::default().to_array()[i].to_bits(), hex_f64(f[6]).to_bits(), "{} default", f[2]);
                fields += 1;
            }
            "k" => {
                let i: usize = f[1].parse().unwrap();
                let (v, want) = (hex_f64(f[2]), hex_f64(f[3]));
                let got = clamp_field(i, v);
                assert_eq!(got.to_bits(), want.to_bits(), "clamp {}({v:e}): Rust {got:e}, TS {want:e}", SETUP_WIRE_FIELDS[i]);
                clamps += 1;
            }
            "w" => {
                let n = SETUP_WIRE_FIELD_COUNT;
                let input = ChassisSetup::from_array(values(&f[1..=n]));
                let bytes = hex_bytes(f[n + 1]);
                let wire = encode_chassis_setup_wire_array(&input);
                assert_eq!(wire.as_slice(), bytes.as_slice(), "encode {input:?}");
                // Into a larger buffer: the first 260 bytes, the rest untouched
                let mut big = vec![0xa5u8; SETUP_WIRE_BYTES + 7];
                encode_chassis_setup_wire(&input, &mut big).unwrap();
                assert!(big[..SETUP_WIRE_BYTES] == wire[..] && big[SETUP_WIRE_BYTES..].iter().all(|&b| b == 0xa5));
                same_setup("decode of an encoded wire", &decode_chassis_setup_wire(&bytes).unwrap(), &values(&f[n + 2..]));
                encoded += 1;
            }
            "d" => {
                let bytes = hex_bytes(f[1]);
                same_setup("decode of a raw wire", &decode_chassis_setup_wire(&bytes).unwrap(), &values(&f[2..]));
                decoded += 1;
            }
            "xbase" => base = hex_bytes(f[1]),
            "x" => {
                let (name, want) = (f[1], f[2]);
                let mut b = base.clone();
                let mut ops = f[3..].iter();
                while let Some(op) = ops.next() {
                    match *op {
                        "set" => {
                            let at: usize = ops.next().unwrap().parse().unwrap();
                            let bytes = hex_bytes(ops.next().unwrap());
                            b[at..at + bytes.len()].copy_from_slice(&bytes);
                        }
                        "trunc" => b.truncate(ops.next().unwrap().parse().unwrap()),
                        _ => panic!("{name}: op {op}"),
                    }
                }
                let got = decode_chassis_setup_wire(&b);
                assert_eq!(verdict(&got), want, "{name}: Rust {got:?}");
                malformed += 1;
            }
            _ => panic!("line {l}"),
        }
    }
    println!(
        "{fields} fields (names, limits, defaults), {clamps} clamp cases, {encoded} wires encoded byte for byte and decoded, {decoded} raw wires decoded, {malformed} malformed wires with the TS verdict"
    );
    assert_eq!(fields, SETUP_WIRE_FIELD_COUNT);
    assert!(clamps >= 2500 && encoded >= 15 && decoded >= 9 && malformed >= 34);
}

#[test]
fn errors_print_as_the_ts_messages() {
    assert_eq!(decode_chassis_setup_wire(&[0; 3]).unwrap_err().to_string(), "setup wire: shorter than its header");
    let mut w = encode_chassis_setup_wire_array(&ChassisSetup::default());
    assert_eq!(decode_chassis_setup_wire(&w[..200]).unwrap_err().to_string(), "setup wire: 200 bytes, want 260");
    w[4] = 9;
    assert_eq!(decode_chassis_setup_wire(&w).unwrap_err().to_string(), "setup wire: version 9, want 1");
}
