//! USB HID PID (usage page 0x0F) constant force, as the game's WebHID driver (`src/lib/input/webhid-ffb.ts`) sends it,
//! for the native backends that talk HID themselves (`hidapi` on macOS): one Constant Force effect kept alive on the
//! wheel, its magnitude streamed with Set Constant Force reports.
//!
//! - [`parse_descriptor`] reads a raw HID report descriptor into report items, as a browser's parser lists them;
//! - [`PidLayout::parse`] finds the PID reports among them by their contents (`parsePidLayout`), report ids and bit
//!   positions from the descriptor, never hard-coded;
//! - [`build_report`], [`force_to_raw`], [`build_set_effect_report`] and [`PidLayout::device_control`] encode the
//!   reports byte for byte as the TypeScript does with its generic profile (`tests/hid_pid_ts.rs` compares in Node);
//! - [`setup`] runs the connect sequence over any [`PidTransport`]: reset, stop all, enable actuators, device gain,
//!   Create New Effect + Block Load, Set Effect, zero force, start.
//!
//! The per-wheel profiles of the WebHID driver (Thrustmaster's T150 axis flags, MOZA's timings…) and its optional
//! condition effects are not ported: the native path drives the generic profile and leaves wheels that need more to
//! DirectInput or evdev.
//!
//! Sign: a PID direction says where the force comes from, so + magnitude along +X pushes the rim left. Callers pass
//! the game's force (+ = right) to [`PidSession::force_report`], which flips it.

#![forbid(unsafe_code)]

use std::collections::BTreeMap;

const PAGE_PID: u32 = 0x0f;
const PAGE_DESKTOP: u32 = 0x01;
const PAGE_ORDINAL: u32 = 0x0a;

const fn pid(id: u32) -> u32 {
    (PAGE_PID << 16) | id
}

/// Full usages ((page << 16) | id).
pub mod usage {
    use super::pid;
    pub const EFFECT_BLOCK_INDEX: u32 = pid(0x22);
    pub const EFFECT_TYPE: u32 = pid(0x25);
    pub const ET_CONSTANT_FORCE: u32 = pid(0x26);
    pub const DURATION: u32 = pid(0x50);
    pub const GAIN: u32 = pid(0x52);
    pub const TRIGGER_BUTTON: u32 = pid(0x53);
    pub const AXES_ENABLE: u32 = pid(0x55);
    pub const DIRECTION_ENABLE: u32 = pid(0x56);
    pub const DIRECTION: u32 = pid(0x57);
    pub const CP_OFFSET: u32 = pid(0x60);
    pub const POSITIVE_COEFFICIENT: u32 = pid(0x61);
    pub const MAGNITUDE: u32 = pid(0x70);
    pub const EFFECT_OPERATION: u32 = pid(0x78);
    pub const OP_EFFECT_START: u32 = pid(0x79);
    pub const OP_EFFECT_STOP: u32 = pid(0x7b);
    pub const LOOP_COUNT: u32 = pid(0x7c);
    pub const DEVICE_GAIN: u32 = pid(0x7e);
    pub const BLOCK_LOAD_STATUS: u32 = pid(0x8b);
    pub const BLOCK_LOAD_SUCCESS: u32 = pid(0x8c);
    pub const BLOCK_LOAD_FULL: u32 = pid(0x8d);
    pub const BLOCK_LOAD_ERROR: u32 = pid(0x8e);
    pub const DEVICE_CONTROL: u32 = pid(0x96);
    pub const DC_ENABLE_ACTUATORS: u32 = pid(0x97);
    pub const DC_DISABLE_ACTUATORS: u32 = pid(0x98);
    pub const DC_STOP_ALL_EFFECTS: u32 = pid(0x99);
    pub const DC_DEVICE_RESET: u32 = pid(0x9a);
    pub const DC_DEVICE_PAUSE: u32 = pid(0x9b);
    pub const DC_DEVICE_CONTINUE: u32 = pid(0x9c);
    pub const BYTE_COUNT: u32 = pid(0xac);
}

use usage as U;

const DEVICE_CONTROL_FLAGS: [u32; 6] = [
    U::DC_ENABLE_ACTUATORS,
    U::DC_DISABLE_ACTUATORS,
    U::DC_STOP_ALL_EFFECTS,
    U::DC_DEVICE_RESET,
    U::DC_DEVICE_PAUSE,
    U::DC_DEVICE_CONTINUE,
];

/// Array fields: the child usages that tell which selector a field is, and the key it is stored under.
const SELECTORS: [(u32, u32, u32); 4] =
    [(U::EFFECT_TYPE, 0x26, 0x43), (U::EFFECT_OPERATION, 0x79, 0x7b), (U::DEVICE_CONTROL, 0x97, 0x9c), (U::BLOCK_LOAD_STATUS, 0x8c, 0x8e)];

/// Ordinal usage n (Direction is one Ordinal field per axis: ordinal 1 = X).
#[must_use]
pub const fn ordinal(n: u32) -> u32 {
    (PAGE_ORDINAL << 16) | n
}

/// Direction for "along +X" (90°, east) as a fraction of the direction field's range.
const DIRECTION_X_FRACTION: f64 = 0.25;

// ---- Report items ----

/// One main item of a report, as WebHID's `HIDReportItem` lists it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ReportItem {
    /// Each usage is (page << 16) | id
    pub usages: Vec<u32>,
    pub usage_minimum: Option<u32>,
    pub usage_maximum: Option<u32>,
    pub is_range: bool,
    pub report_size: u32,
    pub report_count: u32,
    pub logical_minimum: Option<i64>,
    pub logical_maximum: Option<i64>,
    pub is_array: bool,
    pub is_constant: bool,
}

/// A report: its id (0 when the device uses none) and items in order.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Report {
    pub report_id: u8,
    pub items: Vec<ReportItem>,
}

/// The reports of a descriptor by kind, each report's items in descriptor order.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Reports {
    pub input: Vec<Report>,
    pub output: Vec<Report>,
    pub feature: Vec<Report>,
}

#[derive(Clone, Copy, Default)]
struct Globals {
    usage_page: u32,
    logical_min: Option<i64>,
    logical_max: Option<i64>,
    report_size: u32,
    report_count: u32,
    report_id: u8,
}

fn data_u32(d: &[u8]) -> u32 {
    d.iter().rev().fold(0, |acc, &b| (acc << 8) | u32::from(b))
}

fn data_i64(d: &[u8]) -> i64 {
    let u = i64::from(data_u32(d));
    match d.len() {
        1 => i64::from(i8::from_ne_bytes([d[0]])),
        2 => i64::from(i16::from_le_bytes([d[0], d[1]])),
        4 => i64::from(i32::from_le_bytes([d[0], d[1], d[2], d[3]])),
        _ => u,
    }
}

fn push_item(list: &mut Vec<Report>, id: u8, item: ReportItem) {
    if let Some(r) = list.iter_mut().find(|r| r.report_id == id) {
        r.items.push(item);
    } else {
        list.push(Report { report_id: id, items: vec![item] });
    }
}

/// Reads a raw report descriptor (short items; long items are skipped). Logical minimum and maximum are read signed,
/// as the HID spec has them (a one-byte "Logical Maximum (255)" reads −1; [`PidLayout`] repairs it).
#[must_use]
pub fn parse_descriptor(desc: &[u8]) -> Reports {
    let mut out = Reports::default();
    let mut g = Globals::default();
    let mut stack: Vec<Globals> = Vec::new();
    let mut usages: Vec<u32> = Vec::new();
    let (mut umin, mut umax): (Option<u32>, Option<u32>) = (None, None);
    let mut i = 0;
    while i < desc.len() {
        let prefix = desc[i];
        if prefix == 0xfe {
            // Long item: size, tag, data
            let n = desc.get(i + 1).copied().map_or(0, usize::from);
            i += 3 + n;
            continue;
        }
        let size = match prefix & 3 {
            3 => 4,
            s => usize::from(s),
        };
        let Some(d) = desc.get(i + 1..i + 1 + size) else { break };
        i += 1 + size;
        let full = |u: u32| if size == 4 { u } else { (g.usage_page << 16) | (u & 0xffff) };
        match prefix & 0xfc {
            // Main: Input, Output, Feature
            0x80 | 0x90 | 0xb0 => {
                let flags = data_u32(d);
                let item = ReportItem {
                    usages: std::mem::take(&mut usages),
                    usage_minimum: umin,
                    usage_maximum: umax,
                    is_range: umin.is_some() && umax.is_some(),
                    report_size: g.report_size,
                    report_count: g.report_count,
                    logical_minimum: g.logical_min,
                    logical_maximum: g.logical_max,
                    is_array: flags & 2 == 0,
                    is_constant: flags & 1 != 0,
                };
                let list = match prefix & 0xfc {
                    0x80 => &mut out.input,
                    0x90 => &mut out.output,
                    _ => &mut out.feature,
                };
                push_item(list, g.report_id, item);
                (umin, umax) = (None, None);
            }
            // Collection / End Collection: locals end
            0xa0 | 0xc0 => {
                usages.clear();
                (umin, umax) = (None, None);
            }
            // Globals
            0x04 => g.usage_page = data_u32(d) & 0xffff,
            0x14 => g.logical_min = Some(data_i64(d)),
            0x24 => g.logical_max = Some(data_i64(d)),
            0x74 => g.report_size = data_u32(d),
            0x84 => g.report_id = u8::try_from(data_u32(d)).unwrap_or(0),
            0x94 => g.report_count = data_u32(d),
            0xa4 => stack.push(g),
            0xb4 => g = stack.pop().unwrap_or_default(),
            // Locals
            0x08 => usages.push(full(data_u32(d))),
            0x18 => umin = Some(full(data_u32(d))),
            0x28 => umax = Some(full(data_u32(d))),
            _ => {}
        }
    }
    out
}

// ---- Layout ----

/// Where one field sits in a report's data (the report id byte not counted).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FieldLayout {
    pub bit_offset: u32,
    pub bit_size: u32,
    /// Normalised logical range
    pub min: i64,
    pub max: i64,
    pub signed: bool,
    /// Array (selector) fields: the usages it can select; the value is `min + index`
    pub usages: Option<Vec<u32>>,
}

/// A report's layout.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReportLayout {
    pub report_id: u8,
    /// Total data bits including padding
    pub bit_length: u32,
    /// Every field in report order, keyed by usage (selectors by their parent usage); repeats kept
    pub field_list: Vec<(u32, FieldLayout)>,
}

impl ReportLayout {
    /// The first field for a usage.
    #[must_use]
    pub fn field(&self, usage: u32) -> Option<&FieldLayout> {
        self.field_list.iter().find(|(u, _)| *u == usage).map(|(_, f)| f)
    }

    fn has(&self, usage: u32) -> bool {
        self.field(usage).is_some()
    }

    fn distinct_keys(&self) -> usize {
        let mut keys: Vec<u32> = self.field_list.iter().map(|(u, _)| *u).collect();
        keys.sort_unstable();
        keys.dedup();
        keys.len()
    }

    /// Data bytes the report takes.
    #[must_use]
    pub const fn byte_len(&self) -> usize {
        self.bit_length.div_ceil(8) as usize
    }
}

fn normalise_range(min: Option<i64>, max: Option<i64>, bit_size: u32) -> (i64, i64) {
    let bits = bit_size.min(32);
    let full = (1i64 << bits) - 1;
    let mut lo = min.unwrap_or(0);
    let mut hi = max.unwrap_or(if lo < 0 { (1i64 << (bits.max(1) - 1)) - 1 } else { full });
    if hi < lo {
        if lo >= 0 {
            hi = full;
        } else {
            std::mem::swap(&mut lo, &mut hi);
        }
    }
    if lo == 0 && hi == 0 {
        hi = full;
    }
    (lo, hi)
}

fn expand_usages(item: &ReportItem) -> Vec<u32> {
    if !item.usages.is_empty() {
        return item.usages.clone();
    }
    match (item.is_range, item.usage_minimum, item.usage_maximum) {
        (true, Some(lo), Some(hi)) => (lo..=hi).take(512).collect(),
        _ => Vec::new(),
    }
}

fn detect_selector(usages: &[u32]) -> Option<(u32, Vec<u32>)> {
    SELECTORS.iter().find_map(|&(key, lo, hi)| {
        let mine: Vec<u32> = usages.iter().copied().filter(|u| u >> 16 == PAGE_PID && (lo..=hi).contains(&(u & 0xffff))).collect();
        (!mine.is_empty()).then_some((key, mine))
    })
}

/// A report's layout from its items (`parseReport`, descriptor order).
#[must_use]
pub fn parse_report(report_id: u8, items: &[ReportItem]) -> ReportLayout {
    let mut field_list = Vec::new();
    let mut offset: u32 = 0;
    for item in items {
        let (size, count) = (item.report_size, item.report_count);
        if !item.is_constant && size > 0 && count > 0 {
            let usages = expand_usages(item);
            let (min, max) = normalise_range(item.logical_minimum, item.logical_maximum, size);
            let signed = min < 0;
            let field = |bit_offset: u32, sel: Option<Vec<u32>>| FieldLayout { bit_offset, bit_size: size, min, max, signed, usages: sel };
            if item.is_array {
                if let Some((key, sel)) = detect_selector(&usages) {
                    field_list.push((key, field(offset, Some(sel))));
                } else if let Some(&first) = usages.first() {
                    field_list.push((first, field(offset, Some(usages.clone()))));
                }
            } else if !usages.is_empty() {
                for k in 0..count {
                    let u = usages[usize::try_from(k).unwrap_or(usize::MAX).min(usages.len() - 1)];
                    field_list.push((u, field(offset + k * size, None)));
                }
            }
        }
        offset += size * count;
    }
    ReportLayout { report_id, bit_length: offset, field_list }
}

/// The PID reports a wheel offers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PidLayout {
    pub constant_force: ReportLayout,
    pub effect_operation: ReportLayout,
    pub set_effect: Option<ReportLayout>,
    pub set_condition: Option<ReportLayout>,
    pub device_control: Option<ReportLayout>,
    pub device_gain: Option<ReportLayout>,
    pub block_free: Option<ReportLayout>,
    pub create_new_effect: Option<ReportLayout>,
    pub block_load: Option<ReportLayout>,
    pub pool: Option<ReportLayout>,
}

/// One listing per report id, the most complete (most bits) where a report is listed more than once.
fn gather(reports: &[Report]) -> BTreeMap<u8, &[ReportItem]> {
    let mut out: BTreeMap<u8, (&[ReportItem], u64)> = BTreeMap::new();
    for r in reports {
        let bits: u64 = r.items.iter().map(|i| u64::from(i.report_size) * u64::from(i.report_count)).sum();
        if out.get(&r.report_id).is_none_or(|&(_, b)| bits > b) {
            out.insert(r.report_id, (&r.items, bits));
        }
    }
    out.into_iter().map(|(k, (items, _))| (k, items)).collect()
}

impl PidLayout {
    /// Finds the PID reports by their contents (`parsePidLayout`); `None` without a usable Set Constant Force and
    /// Effect Operation. Reports listed once per collection go in as separate entries; the fullest listing wins.
    #[must_use]
    pub fn parse(output: &[Report], feature: &[Report]) -> Option<Self> {
        let mut constant_force: Option<ReportLayout> = None;
        let mut effect_operation = None;
        let mut set_effect = None;
        let mut set_condition = None;
        let mut device_control = None;
        let mut device_gain = None;
        let mut block_free = None;
        for (id, items) in gather(output) {
            let l = parse_report(id, items);
            let keys = l.distinct_keys();
            if l.has(U::EFFECT_TYPE) {
                set_effect.get_or_insert(l);
            } else if l.has(U::CP_OFFSET) && l.has(U::POSITIVE_COEFFICIENT) {
                set_condition.get_or_insert(l);
            } else if l.has(U::EFFECT_OPERATION) {
                let ok = l.field(U::EFFECT_OPERATION).and_then(|f| f.usages.as_ref()).is_some_and(|u| u.contains(&U::OP_EFFECT_START))
                    && l.has(U::EFFECT_BLOCK_INDEX);
                if ok && effect_operation.is_none() {
                    effect_operation = Some(l);
                }
            } else if l.has(U::DEVICE_CONTROL) || DEVICE_CONTROL_FLAGS.iter().any(|&u| l.has(u)) {
                device_control.get_or_insert(l);
            } else if l.has(U::DEVICE_GAIN) {
                device_gain.get_or_insert(l);
            } else if l.has(U::MAGNITUDE) && l.has(U::EFFECT_BLOCK_INDEX) {
                let periodic_like = l.has(pid(0x72)) || l.has(pid(0x6f)) || l.has(pid(0x71));
                if !periodic_like && constant_force.as_ref().is_none_or(|c| keys < c.distinct_keys()) {
                    constant_force = Some(l);
                }
            } else if keys == 1 && l.has(U::EFFECT_BLOCK_INDEX) {
                block_free.get_or_insert(l);
            }
        }
        let (mut create_new_effect, mut block_load, mut pool) = (None, None, None);
        for (id, items) in gather(feature) {
            let l = parse_report(id, items);
            if l.has(U::EFFECT_TYPE) {
                create_new_effect.get_or_insert(l);
            } else if l.has(U::BLOCK_LOAD_STATUS) {
                block_load.get_or_insert(l);
            } else if l.has(pid(0x80)) || l.has(pid(0x83)) {
                pool.get_or_insert(l);
            }
        }
        Some(Self {
            constant_force: constant_force?,
            effect_operation: effect_operation?,
            set_effect,
            set_condition,
            device_control,
            device_gain,
            block_free,
            create_new_effect,
            block_load,
            pool,
        })
    }

    /// The layout of a raw report descriptor.
    #[must_use]
    pub fn from_descriptor(desc: &[u8]) -> Option<Self> {
        let r = parse_descriptor(desc);
        Self::parse(&r.output, &r.feature)
    }

    /// A Device Control report for `command` (a `DC_*` usage): an array selecting it, or one 1-bit flag per command;
    /// `None` when the wheel has no such command.
    #[must_use]
    pub fn device_control(&self, command: u32) -> Option<(u8, Vec<u8>)> {
        let rep = self.device_control.as_ref()?;
        if let Some(f) = rep.field(U::DEVICE_CONTROL) {
            let v = selector_value(f, command)?;
            return Some(build_report(rep, &[(U::DEVICE_CONTROL, v as f64)]));
        }
        rep.has(command).then(|| build_report(rep, &[(command, 1.0)]))
    }
}

// ---- Encoding ----

fn write_bits(data: &mut [u8], bit_offset: u32, bit_size: u32, value: i64) {
    let u = if value < 0 { value + (1i64 << bit_size.min(62)) } else { value };
    for i in 0..bit_size.min(63) {
        let pos = bit_offset + i;
        let Some(byte) = data.get_mut((pos >> 3) as usize) else { break };
        let mask = 1u8 << (pos & 7);
        if (u >> i) & 1 == 1 {
            *byte |= mask;
        } else {
            *byte &= !mask;
        }
    }
}

/// Reads a field back (Block Load).
#[must_use]
pub fn read_bits(data: &[u8], f: &FieldLayout) -> i64 {
    let mut u: i64 = 0;
    for i in 0..f.bit_size.min(62) {
        let pos = f.bit_offset + i;
        if data.get((pos >> 3) as usize).is_some_and(|b| (b >> (pos & 7)) & 1 == 1) {
            u |= 1 << i;
        }
    }
    if f.signed && f.bit_size > 0 && u >= 1 << (f.bit_size - 1) { u - (1 << f.bit_size) } else { u }
}

/// JavaScript's `Math.round` (halves toward +∞), as an integer.
#[allow(clippy::cast_possible_truncation)]
fn js_round(x: f64) -> i64 {
    let f = x.floor();
    (if x - f >= 0.5 { f + 1.0 } else { f }) as i64
}

/// Builds a report's data from `(usage, value)` pairs: each value rounded and clamped to its field's range; fields not
/// named stay zero; unknown usages and non-finite values are skipped. Returns the report id and the data.
#[must_use]
pub fn build_report(layout: &ReportLayout, values: &[(u32, f64)]) -> (u8, Vec<u8>) {
    let mut data = vec![0u8; layout.byte_len()];
    for &(usage, value) in values {
        let Some(f) = layout.field(usage) else { continue };
        if !value.is_finite() {
            continue;
        }
        write_bits(&mut data, f.bit_offset, f.bit_size, js_round(value).clamp(f.min, f.max));
    }
    (layout.report_id, data)
}

/// The raw value that selects `usage` in an array field (`min + index`).
#[must_use]
pub fn selector_value(field: &FieldLayout, usage: u32) -> Option<i64> {
    let i = field.usages.as_ref()?.iter().position(|&u| u == usage)?;
    Some(field.min + i64::try_from(i).ok()?)
}

/// The usage a raw selector value stands for.
#[must_use]
pub fn selected_usage(field: &FieldLayout, raw: i64) -> Option<u32> {
    field.usages.as_ref()?.get(usize::try_from(raw - field.min).ok()?).copied()
}

/// Force −1..1 → raw magnitude. A signed range maps 0 to 0 and each side to its own end; an unsigned one has its
/// midpoint for 0.
#[must_use]
#[allow(clippy::cast_precision_loss)]
pub fn force_to_raw(field: &FieldLayout, force: f64) -> i64 {
    let f = if force.is_finite() { force.clamp(-1.0, 1.0) } else { 0.0 };
    if field.min < 0 && field.max > 0 {
        return if f >= 0.0 { js_round(f * field.max as f64) } else { js_round(f * -field.min as f64) };
    }
    let mid = (field.min + field.max) as f64 / 2.0;
    js_round(mid + f * (field.max - field.min) as f64 / 2.0)
}

fn is_axis_flag(usage: u32, f: &FieldLayout) -> bool {
    usage >> 16 == PAGE_DESKTOP && f.bit_size == 1
}

/// Set Effect for an infinite, full-gain effect along +X with the generic profile: Duration 0xFFFF (the field's max on
/// a narrower field), Gain max, Trigger Button 0, Direction Enable set, no axis flag set, the first Direction at 90°
/// and any further one at its minimum (`buildSetEffectReport` with `GENERIC_PID_PROFILE`).
#[must_use]
#[allow(clippy::cast_precision_loss, clippy::cast_possible_truncation)]
pub fn build_set_effect_report(set: &ReportLayout, block_index: i64, effect_type: u32) -> (u8, Vec<u8>) {
    let mut data = vec![0u8; set.byte_len()];
    let put = |data: &mut Vec<u8>, f: &FieldLayout, v: f64| write_bits(data, f.bit_offset, f.bit_size, js_round(v).clamp(f.min, f.max));
    let put_raw = |data: &mut Vec<u8>, f: &FieldLayout, v: i64| write_bits(data, f.bit_offset, f.bit_size, v);
    let has_explicit_ordinal1 = set.field_list.iter().any(|(u, _)| *u == ordinal(1));
    let mut axis_directions = 0;
    let mut scalar_directions = 0;
    let mut primary_ordinal_written = false;
    let x_dir = |f: &FieldLayout| f.min as f64 + (f.max - f.min) as f64 * DIRECTION_X_FRACTION;
    for (u, f) in &set.field_list {
        let (u, page) = (*u, *u >> 16);
        if u == U::EFFECT_BLOCK_INDEX {
            put(&mut data, f, block_index as f64);
        } else if u == U::EFFECT_TYPE {
            put(&mut data, f, selector_value(f, effect_type).unwrap_or(1) as f64);
        } else if u == U::DURATION {
            put_raw(&mut data, f, if f.bit_size >= 16 { 0xffff } else { f.max });
        } else if u == U::GAIN {
            put(&mut data, f, f.max as f64);
        } else if u == U::TRIGGER_BUTTON {
            put_raw(&mut data, f, 0);
        } else if u == U::AXES_ENABLE || u == U::DIRECTION_ENABLE {
            put(&mut data, f, 1.0);
        } else if is_axis_flag(u, f) {
            put(&mut data, f, 0.0);
        } else if u == U::DIRECTION {
            let first = scalar_directions == 0;
            scalar_directions += 1;
            put(&mut data, f, if first { x_dir(f) } else { f.min as f64 });
        } else if page == PAGE_ORDINAL || page == PAGE_DESKTOP {
            let primary = if has_explicit_ordinal1 { u == ordinal(1) && !primary_ordinal_written } else { axis_directions == 0 };
            if primary && u == ordinal(1) {
                primary_ordinal_written = true;
            }
            axis_directions += 1;
            put(&mut data, f, if primary { x_dir(f) } else { f.min as f64 });
        }
    }
    (set.report_id, data)
}

// ---- The connect sequence ----

/// What the PID setup needs from a HID connection. Report ids are passed separately from the data (no id byte).
pub trait PidTransport {
    fn send_output(&mut self, report_id: u8, data: &[u8]) -> Result<(), String>;
    fn send_feature(&mut self, report_id: u8, data: &[u8]) -> Result<(), String>;
    /// The feature report's data, without its id byte.
    fn get_feature(&mut self, report_id: u8, len: usize) -> Result<Vec<u8>, String>;
    fn sleep_ms(&mut self, ms: u64);
}

/// A running constant-force effect.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PidSession {
    pub layout: PidLayout,
    pub block_index: i64,
    start: i64,
    stop: Option<i64>,
}

impl PidSession {
    /// The Set Constant Force report for the game's force (+ = turn right; sent negated, see the module notes).
    #[must_use]
    pub fn force_report(&self, force: f64) -> (u8, Vec<u8>) {
        let l = &self.layout.constant_force;
        let raw = l.field(U::MAGNITUDE).map_or(0, |f| force_to_raw(f, -force));
        #[allow(clippy::cast_precision_loss)]
        build_report(l, &[(U::EFFECT_BLOCK_INDEX, self.block_index as f64), (U::MAGNITUDE, raw as f64)])
    }

    /// Effect Operation Stop for the effect, if the wheel has one.
    #[must_use]
    #[allow(clippy::cast_precision_loss)]
    pub fn stop_report(&self) -> Option<(u8, Vec<u8>)> {
        let stop = self.stop?;
        Some(build_report(
            &self.layout.effect_operation,
            &[(U::EFFECT_BLOCK_INDEX, self.block_index as f64), (U::EFFECT_OPERATION, stop as f64)],
        ))
    }

    /// Effect Operation Start, as sent at setup.
    #[must_use]
    #[allow(clippy::cast_precision_loss)]
    pub fn start_report(&self) -> (u8, Vec<u8>) {
        let loops = self.layout.effect_operation.field(U::LOOP_COUNT).map_or(0, |f| f.max.min(255));
        build_report(
            &self.layout.effect_operation,
            &[(U::EFFECT_BLOCK_INDEX, self.block_index as f64), (U::EFFECT_OPERATION, self.start as f64), (U::LOOP_COUNT, loops as f64)],
        )
    }
}

/// Create New Effect, then Block Load read back for the block index (`allocateEffect`): `Ok(None)` when the wheel does
/// not allocate that way or names no block.
fn allocate_effect(t: &mut dyn PidTransport, layout: &PidLayout) -> Result<Option<i64>, String> {
    let (Some(create), Some(load)) = (&layout.create_new_effect, &layout.block_load) else { return Ok(None) };
    let Some(type_value) = create.field(U::EFFECT_TYPE).and_then(|f| selector_value(f, U::ET_CONSTANT_FORCE)) else {
        return Ok(None);
    };
    #[allow(clippy::cast_precision_loss)]
    let (id, data) = build_report(create, &[(U::EFFECT_TYPE, type_value as f64), (U::BYTE_COUNT, 0.0)]);
    t.send_feature(id, &data)?;
    let status_field = load.field(U::BLOCK_LOAD_STATUS);
    let index_field = load.field(U::EFFECT_BLOCK_INDEX);
    let mut saw_blank = false;
    for attempt in 0..3 {
        let bytes = t.get_feature(load.report_id, load.byte_len())?;
        let status = status_field.and_then(|f| selected_usage(f, read_bits(&bytes, f)));
        let index = index_field.map(|f| read_bits(&bytes, f));
        match status {
            Some(U::BLOCK_LOAD_FULL) => return Err("The wheel has no free effect memory".to_owned()),
            Some(U::BLOCK_LOAD_ERROR) => return Err("The wheel refused to create a constant force effect".to_owned()),
            Some(U::BLOCK_LOAD_SUCCESS) => {
                let Some(index) = index else { return Ok(None) };
                if index > 0 {
                    return Ok(Some(index));
                }
                if index_field.is_none_or(|f| f.min > 0) {
                    return Ok(None);
                }
                t.sleep_ms(20);
                let again = t.get_feature(load.report_id, load.byte_len())?;
                let s2 = status_field.and_then(|f| selected_usage(f, read_bits(&again, f)));
                let i2 = index_field.map(|f| read_bits(&again, f));
                return Ok(Some(if s2 == Some(U::BLOCK_LOAD_SUCCESS) && i2.is_some_and(|i| i > 0) { i2.unwrap_or(0) } else { 0 }));
            }
            None => {
                if let Some(i) = index.filter(|&i| i > 0) {
                    return Ok(Some(i));
                }
                saw_blank = true;
            }
            Some(_) => {}
        }
        if attempt < 2 {
            t.sleep_ms(20);
        }
    }
    if saw_blank { Ok(None) } else { Err("The wheel did not confirm the effect it was asked to create".to_owned()) }
}

/// The connect sequence with the generic profile: reset (60 ms), stop all, enable actuators, read the pool, device gain
/// to max, allocate one constant force (block 1 when the wheel does not hand one out), Set Effect, zero force, start.
pub fn setup(t: &mut dyn PidTransport, layout: PidLayout) -> Result<PidSession, String> {
    let start = layout.effect_operation.field(U::EFFECT_OPERATION).and_then(|f| selector_value(f, U::OP_EFFECT_START));
    let (Some(start), true) = (start, layout.constant_force.has(U::MAGNITUDE)) else {
        return Err("The wheel's force-feedback reports are not usable (no magnitude or start command)".to_owned());
    };
    let stop = layout.effect_operation.field(U::EFFECT_OPERATION).and_then(|f| selector_value(f, U::OP_EFFECT_STOP));
    if let Some((id, d)) = layout.device_control(U::DC_DEVICE_RESET) {
        t.send_output(id, &d)?;
        t.sleep_ms(60);
    }
    if let Some((id, d)) = layout.device_control(U::DC_STOP_ALL_EFFECTS) {
        t.send_output(id, &d)?;
    }
    if let Some((id, d)) = layout.device_control(U::DC_ENABLE_ACTUATORS) {
        t.send_output(id, &d)?;
    }
    if let Some(pool) = &layout.pool {
        let _ = t.get_feature(pool.report_id, pool.byte_len());
    }
    if let Some(g) = &layout.device_gain {
        if let Some(f) = g.field(U::DEVICE_GAIN) {
            #[allow(clippy::cast_precision_loss)]
            let (id, d) = build_report(g, &[(U::DEVICE_GAIN, f.max as f64)]);
            t.send_output(id, &d)?;
        }
    }
    let block_index = allocate_effect(t, &layout)?.unwrap_or(1);
    if let Some(set) = &layout.set_effect {
        let (id, d) = build_set_effect_report(set, block_index, U::ET_CONSTANT_FORCE);
        t.send_output(id, &d)?;
    }
    let session = PidSession { layout, block_index, start, stop };
    let (id, d) = session.force_report(0.0);
    t.send_output(id, &d)?;
    let (id, d) = session.start_report();
    t.send_output(id, &d)?;
    Ok(session)
}

/// Zero force, stop the effect, stop all and disable the actuators: every write tried, errors ignored.
pub fn teardown(t: &mut dyn PidTransport, session: &PidSession) {
    let (id, d) = session.force_report(0.0);
    let _ = t.send_output(id, &d);
    if let Some((id, d)) = session.stop_report() {
        let _ = t.send_output(id, &d);
    }
    for cmd in [U::DC_STOP_ALL_EFFECTS, U::DC_DISABLE_ACTUATORS] {
        if let Some((id, d)) = session.layout.device_control(cmd) {
            let _ = t.send_output(id, &d);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The verify suite's generic PID wheel (`pidCollections` in verify-webhid-ffb.ts) as a raw descriptor.
    pub(crate) fn generic_descriptor() -> Vec<u8> {
        let mut d = Vec::new();
        let mut e = |b: &[u8]| d.extend_from_slice(b);
        // Joystick with X, input report 2
        e(&[0x05, 0x01, 0x09, 0x04, 0xa1, 0x01, 0x85, 0x02, 0x09, 0x30, 0x15, 0x00, 0x27, 0xff, 0xff, 0x00, 0x00]);
        e(&[0x75, 0x10, 0x95, 0x01, 0x81, 0x02, 0xc0]);
        e(&[0x05, 0x0f, 0x09, 0x92, 0xa1, 0x02]);
        // Set Effect, report 1
        e(&[0x85, 0x01, 0x09, 0x22, 0x15, 0x01, 0x25, 0x28, 0x75, 0x08, 0x95, 0x01, 0x91, 0x02]);
        e(&[0x09, 0x25, 0xa1, 0x02, 0x09, 0x26, 0x09, 0x27, 0x09, 0x30, 0x15, 0x01, 0x25, 0x03, 0x75, 0x08, 0x95, 0x01, 0x91, 0x00, 0xc0]);
        e(&[0x09, 0x50, 0x15, 0x00, 0x26, 0xff, 0x7f, 0x75, 0x10, 0x95, 0x01, 0x91, 0x02]);
        e(&[0x09, 0x54, 0x91, 0x02, 0x09, 0x51, 0x91, 0x02]);
        e(&[0x09, 0x52, 0x26, 0xff, 0x00, 0x75, 0x08, 0x91, 0x02, 0x09, 0x53, 0x91, 0x02]);
        e(&[0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x25, 0x01, 0x75, 0x01, 0x95, 0x02, 0x91, 0x02]);
        e(&[0x05, 0x0f, 0x09, 0x56, 0x95, 0x01, 0x91, 0x02, 0x95, 0x05, 0x91, 0x03]);
        e(&[0x05, 0x0a, 0x09, 0x01, 0x09, 0x02, 0x26, 0xff, 0x00, 0x75, 0x08, 0x95, 0x02, 0x91, 0x02]);
        e(&[0x05, 0x0f, 0x09, 0xa7, 0x26, 0xff, 0x7f, 0x75, 0x10, 0x95, 0x01, 0x91, 0x02]);
        // Set Constant Force, report 5
        e(&[0x85, 0x05, 0x09, 0x22, 0x15, 0x01, 0x25, 0x28, 0x75, 0x08, 0x95, 0x01, 0x91, 0x02]);
        e(&[0x09, 0x70, 0x16, 0xf0, 0xd8, 0x26, 0x10, 0x27, 0x75, 0x10, 0x91, 0x02]);
        // Effect Operation, report 10
        e(&[0x85, 0x0a, 0x09, 0x22, 0x15, 0x01, 0x25, 0x28, 0x75, 0x08, 0x95, 0x01, 0x91, 0x02]);
        e(&[0x09, 0x78, 0xa1, 0x02, 0x09, 0x79, 0x09, 0x7a, 0x09, 0x7b, 0x15, 0x01, 0x25, 0x03, 0x91, 0x00, 0xc0]);
        e(&[0x09, 0x7c, 0x15, 0x00, 0x26, 0xff, 0x00, 0x91, 0x02]);
        // Device Control, report 12
        e(&[0x85, 0x0c, 0x09, 0x96, 0xa1, 0x02, 0x09, 0x97, 0x09, 0x98, 0x09, 0x99, 0x09, 0x9a, 0x09, 0x9b, 0x09, 0x9c]);
        e(&[0x15, 0x01, 0x25, 0x06, 0x75, 0x08, 0x95, 0x01, 0x91, 0x00, 0xc0]);
        // Device Gain, report 13
        e(&[0x85, 0x0d, 0x09, 0x7e, 0x15, 0x00, 0x26, 0xff, 0x00, 0x91, 0x02]);
        // Create New Effect (feature 17): type + byte count
        e(&[0x85, 0x11, 0x09, 0x25, 0xa1, 0x02, 0x09, 0x26, 0x09, 0x27, 0x09, 0x30, 0x15, 0x01, 0x25, 0x03, 0xb1, 0x00, 0xc0]);
        e(&[0x09, 0xac, 0x15, 0x00, 0x26, 0xff, 0x01, 0x75, 0x10, 0xb1, 0x02]);
        // Block Load (feature 18): index, status, RAM pool available
        e(&[0x85, 0x12, 0x09, 0x22, 0x15, 0x01, 0x25, 0x28, 0x75, 0x08, 0xb1, 0x02]);
        e(&[0x09, 0x8b, 0xa1, 0x02, 0x09, 0x8c, 0x09, 0x8d, 0x09, 0x8e, 0x25, 0x03, 0xb1, 0x00, 0xc0]);
        e(&[0x09, 0xad, 0x15, 0x00, 0x27, 0xff, 0xff, 0x00, 0x00, 0x75, 0x10, 0xb1, 0x02]);
        e(&[0xc0]);
        d
    }

    #[derive(Default)]
    struct Fake {
        sent: Vec<(char, u8, Vec<u8>)>,
        block_load: Vec<u8>,
    }

    impl PidTransport for Fake {
        fn send_output(&mut self, id: u8, data: &[u8]) -> Result<(), String> {
            self.sent.push(('o', id, data.to_vec()));
            Ok(())
        }
        fn send_feature(&mut self, id: u8, data: &[u8]) -> Result<(), String> {
            self.sent.push(('f', id, data.to_vec()));
            Ok(())
        }
        fn get_feature(&mut self, id: u8, len: usize) -> Result<Vec<u8>, String> {
            let mut v = self.block_load.clone();
            v.resize(len, 0);
            self.sent.push(('g', id, Vec::new()));
            Ok(v)
        }
        fn sleep_ms(&mut self, _ms: u64) {}
    }

    #[test]
    fn raw_descriptor_gives_the_generic_layout() {
        let l = PidLayout::from_descriptor(&generic_descriptor()).expect("PID layout");
        assert_eq!(l.constant_force.report_id, 5);
        assert_eq!(l.effect_operation.report_id, 10);
        assert_eq!(l.set_effect.as_ref().map(|r| r.report_id), Some(1));
        assert_eq!(l.device_control.as_ref().map(|r| r.report_id), Some(12));
        assert_eq!(l.device_gain.as_ref().map(|r| r.report_id), Some(13));
        assert_eq!(l.create_new_effect.as_ref().map(|r| r.report_id), Some(17));
        assert_eq!(l.block_load.as_ref().map(|r| r.report_id), Some(18));
        let set = l.set_effect.as_ref().expect("set effect");
        assert_eq!(set.bit_length, 8 * 15);
        let mag = l.constant_force.field(U::MAGNITUDE).expect("magnitude");
        assert_eq!((mag.min, mag.max, mag.bit_offset), (-10000, 10000, 8));
    }

    #[test]
    fn setup_sends_the_sequence() {
        let l = PidLayout::from_descriptor(&generic_descriptor()).expect("PID layout");
        let mut t = Fake { block_load: vec![3, 1, 0, 0], ..Fake::default() };
        let s = setup(&mut t, l).expect("setup");
        assert_eq!(s.block_index, 3);
        let ids: Vec<(char, u8)> = t.sent.iter().map(|(k, id, _)| (*k, *id)).collect();
        assert_eq!(ids, [('o', 12), ('o', 12), ('o', 12), ('o', 13), ('f', 17), ('g', 18), ('o', 1), ('o', 5), ('o', 10)]);
        // Reset selects 4 (min 1 + index 3), gain 255, create selects constant force (1)
        assert_eq!(t.sent[0].2, [4]);
        assert_eq!(t.sent[3].2, [255]);
        assert_eq!(t.sent[4].2, [1, 0, 0]);
        // Start: block 3, Start (1), loop count 255
        assert_eq!(t.sent[8].2, [3, 1, 255]);
        // + = right goes out negated: −10000 = 0xd8f0
        assert_eq!(s.force_report(1.0), (5, vec![3, 0xf0, 0xd8]));
        assert_eq!(s.force_report(-0.5), (5, vec![3, 0x88, 0x13]));
        let mut t2 = Fake::default();
        teardown(&mut t2, &s);
        assert_eq!(t2.sent.iter().map(|(_, id, _)| *id).collect::<Vec<_>>(), [5, 10, 12, 12]);
        assert_eq!(t2.sent[1].2, [3, 3, 0], "Stop selects 3");
    }

    fn var(usages: &[u32], size: u32, count: u32, min: i64, max: i64) -> ReportItem {
        ReportItem {
            usages: usages.to_vec(),
            report_size: size,
            report_count: count,
            logical_minimum: Some(min),
            logical_maximum: Some(max),
            ..ReportItem::default()
        }
    }

    fn sel(usages: &[u32], max: i64) -> ReportItem {
        ReportItem { is_array: true, ..var(usages, 8, 1, 1, max) }
    }

    #[test]
    fn raw_parser_matches_the_collection_form() {
        // The same wheel as generic_descriptor(), written as WebHID lists it (verify-webhid-ffb.ts pidCollections)
        let index = var(&[pid(0x22)], 8, 1, 1, 40);
        let (x, y) = ((PAGE_DESKTOP << 16) | 0x30, (PAGE_DESKTOP << 16) | 0x31);
        let et = [pid(0x26), pid(0x27), pid(0x30)];
        let output = vec![
            Report {
                report_id: 1,
                items: vec![
                    index.clone(),
                    sel(&et, 3),
                    var(&[pid(0x50)], 16, 1, 0, 32767),
                    var(&[pid(0x54)], 16, 1, 0, 32767),
                    var(&[pid(0x51)], 16, 1, 0, 32767),
                    var(&[pid(0x52)], 8, 1, 0, 255),
                    var(&[pid(0x53)], 8, 1, 0, 255),
                    var(&[x, y], 1, 2, 0, 1),
                    var(&[pid(0x56)], 1, 1, 0, 1),
                    ReportItem { is_constant: true, ..var(&[], 1, 5, 0, 1) },
                    var(&[ordinal(1), ordinal(2)], 8, 2, 0, 255),
                    var(&[pid(0xa7)], 16, 1, 0, 32767),
                ],
            },
            Report { report_id: 5, items: vec![index.clone(), var(&[pid(0x70)], 16, 1, -10000, 10000)] },
            Report { report_id: 10, items: vec![index.clone(), sel(&[pid(0x79), pid(0x7a), pid(0x7b)], 3), var(&[pid(0x7c)], 8, 1, 0, 255)] },
            Report { report_id: 12, items: vec![sel(&DEVICE_CONTROL_FLAGS, 6)] },
            Report { report_id: 13, items: vec![var(&[pid(0x7e)], 8, 1, 0, 255)] },
        ];
        let feature = vec![
            Report { report_id: 17, items: vec![sel(&et, 3), var(&[pid(0xac)], 16, 1, 0, 511)] },
            Report {
                report_id: 18,
                items: vec![index, sel(&[pid(0x8c), pid(0x8d), pid(0x8e)], 3), var(&[pid(0xad)], 16, 1, 0, 65535)],
            },
        ];
        let from_items = PidLayout::parse(&output, &feature).expect("layout");
        let from_raw = PidLayout::from_descriptor(&generic_descriptor()).expect("layout");
        assert_eq!(from_raw, from_items);
    }

    #[test]
    fn full_block_memory_is_an_error() {
        let l = PidLayout::from_descriptor(&generic_descriptor()).expect("PID layout");
        let mut t = Fake { block_load: vec![0, 2, 0, 0], ..Fake::default() };
        assert_eq!(setup(&mut t, l).err().as_deref(), Some("The wheel has no free effect memory"));
    }

    #[test]
    fn ranges_and_forces() {
        assert_eq!(normalise_range(Some(0), Some(-1), 8), (0, 255));
        assert_eq!(normalise_range(Some(0), Some(0), 1), (0, 1));
        assert_eq!(normalise_range(Some(-10000), Some(10000), 16), (-10000, 10000));
        let unsigned = FieldLayout { bit_offset: 0, bit_size: 8, min: 0, max: 255, signed: false, usages: None };
        assert_eq!(force_to_raw(&unsigned, 0.0), 128);
        assert_eq!(force_to_raw(&unsigned, -1.0), 0);
        assert_eq!(force_to_raw(&unsigned, 1.0), 255);
        assert_eq!(force_to_raw(&unsigned, f64::NAN), 128);
    }
}
