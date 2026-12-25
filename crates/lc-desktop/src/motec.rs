//! MoTeC i2 log files: the `.ld` data file and the `.ldx` file beside it that holds the lap beacons, written for the
//! telemetry export ([`crate::telemetry`]).
//!
//! MoTeC doesn't publish the `.ld` layout. This writer follows the layout as read from the bytes of an existing log (a
//! simulator's export, `JBonifay/motec-file-parser`'s `sample.ld`, Apache-2.0): every offset below was checked
//! against that file. No reader or writer's code was used. A file is:
//!
//! - the head, [`HEAD_BYTES`] at offset 0: the pointers to the first channel's metadata, the first channel's data and
//!   the event block; the logger's device fields; the date, time, driver, vehicle and venue; a short comment;
//! - the event block ([`EVENT_BYTES`]): event name, session, a long comment and the pointer to the venue block;
//! - the venue block ([`VENUE_BYTES`]): its name and the pointer to the vehicle block;
//! - the vehicle block ([`VEHICLE_BYTES`]): id, weight, type and comment;
//! - one [`CHANNEL_META_BYTES`] metadata record per channel, a doubly linked list (previous, next), each pointing to
//!   its samples;
//! - the samples, one channel after another.
//!
//! Every number is little-endian. The event, venue and vehicle blocks come straight after the head, so their 16-bit
//! pointers always reach them. Every channel is written as 32-bit floats with no scaling (`value = raw`). Text is
//! ASCII, NUL-padded, cut to leave at least one NUL: other letters are spelt without their accents where that is
//! plain, and `?` otherwise.
//!
//! The `.ldx` is XML: the lap beacons (`Marker` elements, their times in microseconds from the log's start) and a few
//! `Details` strings (total laps, fastest lap and its time).
//!
//! Some head words have no known meaning; they hold the values the sample holds. Whether MoTeC i2 Pro itself opens
//! these files hasn't been checked: nobody here has a copy.

use std::fmt::Write as _;

/// The head's size: the event block starts here.
pub const HEAD_BYTES: usize = 1762;
/// The event block's size, and where the venue block goes after it (the venue pointer is read as 32 bits by some
/// readers, so 6 bytes are left free after it).
pub const EVENT_BYTES: usize = 1154;
const EVENT_SPAN: usize = 1160;
/// The venue block's size, and where the vehicle block goes after it.
pub const VENUE_BYTES: usize = 1100;
const VENUE_SPAN: usize = 1104;
/// The vehicle block's size.
pub const VEHICLE_BYTES: usize = 260;
/// One channel's metadata record.
pub const CHANNEL_META_BYTES: usize = 124;

/// Where each field of the head is (bytes from the file's start).
pub mod head {
    /// Always 0x40
    pub const MARKER: usize = 0x000;
    /// The first channel's metadata
    pub const META_PTR: usize = 0x008;
    /// The first channel's samples
    pub const DATA_PTR: usize = 0x00C;
    /// The event block
    pub const EVENT_PTR: usize = 0x024;
    /// Three 16-bit words of unknown meaning (2, 0x4240, 0x000F in the sample)
    pub const UNKNOWN_A: usize = 0x040;
    /// The logger's serial number
    pub const DEVICE_SERIAL: usize = 0x046;
    /// The logger's type, 8 bytes ("ADL")
    pub const DEVICE_TYPE: usize = 0x04A;
    /// The logger's version (420)
    pub const DEVICE_VERSION: usize = 0x052;
    /// A 16-bit word of unknown meaning (0x0080 in the sample)
    pub const UNKNOWN_B: usize = 0x054;
    /// The channel count, as two 16-bit words
    pub const CHANNEL_COUNT: usize = 0x056;
    /// `DD/MM/YYYY`, 16 bytes
    pub const DATE: usize = 0x05E;
    /// `HH:MM:SS`, 16 bytes
    pub const TIME: usize = 0x07E;
    /// 64 bytes each
    pub const DRIVER: usize = 0x09E;
    pub const VEHICLE: usize = 0x0DE;
    pub const VENUE: usize = 0x15E;
    /// A 32-bit word of unknown meaning (0x00D2_0822 in the sample)
    pub const UNKNOWN_C: usize = 0x5DE;
    /// 64 bytes
    pub const SHORT_COMMENT: usize = 0x624;
}

/// Where each field of the event block is (bytes from its start).
pub mod event {
    /// 64 bytes each
    pub const NAME: usize = 0;
    pub const SESSION: usize = 64;
    /// 1024 bytes
    pub const COMMENT: usize = 128;
    /// The venue block
    pub const VENUE_PTR: usize = 1152;
}

/// Where each field of the venue block is.
pub mod venue {
    /// 64 bytes
    pub const NAME: usize = 0;
    /// The vehicle block, 16 bits
    pub const VEHICLE_PTR: usize = 1098;
}

/// Where each field of the vehicle block is.
pub mod vehicle {
    /// 64 bytes, and again at 64 (as in the sample)
    pub const ID: usize = 0;
    pub const ID_AGAIN: usize = 64;
    /// kg
    pub const WEIGHT: usize = 192;
    /// 32 bytes each
    pub const TYPE: usize = 196;
    pub const COMMENT: usize = 228;
}

/// Where each field of a channel's metadata record is.
pub mod channel {
    /// The previous and next records (0: none)
    pub const PREV: usize = 0;
    pub const NEXT: usize = 4;
    /// The channel's samples, and how many there are
    pub const DATA_PTR: usize = 8;
    pub const COUNT: usize = 12;
    /// A 16-bit id
    pub const ID: usize = 16;
    /// The sample type: 7 with size 4 is a 32-bit float
    pub const KIND: usize = 18;
    pub const SIZE: usize = 20;
    /// Samples a second
    pub const RATE: usize = 22;
    /// `value = (raw / scale × 10^-decimals + shift) × mul`, 16 bits each
    pub const SHIFT: usize = 24;
    pub const MUL: usize = 26;
    pub const SCALE: usize = 28;
    pub const DECIMALS: usize = 30;
    /// 32 bytes
    pub const NAME: usize = 32;
    /// 8 bytes: logs disagree on whether this is a short name or the unit, so the unit goes here and in [`UNIT`]
    pub const SHORT: usize = 64;
    /// 12 bytes
    pub const UNIT: usize = 72;
}

/// The type word of a 32-bit float channel.
pub const KIND_FLOAT: u16 = 7;

/// What the head and the event, venue and vehicle blocks say.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LdInfo {
    pub driver: String,
    pub vehicle: String,
    pub venue: String,
    pub event: String,
    pub session: String,
    /// Up to 1023 characters
    pub comment: String,
    /// Up to 63 characters
    pub short_comment: String,
    /// `DD/MM/YYYY`
    pub date: String,
    /// `HH:MM:SS`
    pub time: String,
    pub vehicle_type: String,
    pub vehicle_comment: String,
}

/// One channel: its name (up to 31 characters), unit (up to 7) and samples a second.
#[derive(Clone, Debug, PartialEq)]
pub struct LdChannel {
    pub name: String,
    pub unit: String,
    pub rate_hz: u16,
    pub data: Vec<f32>,
}

/// `s` in ASCII: accented Latin letters without their accents, any other character `?`.
#[must_use]
pub fn ascii(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if c.is_ascii() {
            out.push(if c.is_ascii_control() { ' ' } else { c });
            continue;
        }
        let plain = match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => "a",
            'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' | 'Ā' | 'Ă' | 'Ą' => "A",
            'æ' => "ae",
            'Æ' => "AE",
            'ç' | 'ć' | 'č' => "c",
            'Ç' | 'Ć' | 'Č' => "C",
            'ď' | 'đ' => "d",
            'Ď' | 'Đ' => "D",
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ė' | 'ę' | 'ě' => "e",
            'È' | 'É' | 'Ê' | 'Ë' | 'Ē' | 'Ė' | 'Ę' | 'Ě' => "E",
            'ğ' => "g",
            'Ğ' => "G",
            'ì' | 'í' | 'î' | 'ï' | 'ī' | 'į' | 'ı' => "i",
            'Ì' | 'Í' | 'Î' | 'Ï' | 'Ī' | 'Į' | 'İ' => "I",
            'ł' | 'ľ' | 'ĺ' => "l",
            'Ł' | 'Ľ' | 'Ĺ' => "L",
            'ñ' | 'ń' | 'ň' => "n",
            'Ñ' | 'Ń' | 'Ň' => "N",
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ő' => "o",
            'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' | 'Ō' | 'Ő' => "O",
            'œ' => "oe",
            'Œ' => "OE",
            'ř' | 'ŕ' => "r",
            'Ř' | 'Ŕ' => "R",
            'ś' | 'š' | 'ş' | 'ș' => "s",
            'Ś' | 'Š' | 'Ş' | 'Ș' => "S",
            'ß' => "ss",
            'ť' | 'ţ' | 'ț' => "t",
            'Ť' | 'Ţ' | 'Ț' => "T",
            'ù' | 'ú' | 'û' | 'ü' | 'ū' | 'ů' | 'ű' | 'ų' => "u",
            'Ù' | 'Ú' | 'Û' | 'Ü' | 'Ū' | 'Ů' | 'Ű' | 'Ų' => "U",
            'ý' | 'ÿ' => "y",
            'Ý' | 'Ÿ' => "Y",
            'ź' | 'ż' | 'ž' => "z",
            'Ź' | 'Ż' | 'Ž' => "Z",
            '°' => "",
            '–' | '—' => "-",
            '‘' | '’' => "'",
            '“' | '”' => "\"",
            _ => "?",
        };
        out.push_str(plain);
    }
    out
}

/// Puts `s` (in ASCII) at `at`, in a field of `len` bytes, leaving at least one NUL.
fn put_text(buf: &mut [u8], at: usize, len: usize, s: &str) {
    let a = ascii(s);
    let n = a.len().min(len - 1);
    buf[at..at + n].copy_from_slice(&a.as_bytes()[..n]);
}

fn put_u16(buf: &mut [u8], at: usize, v: u16) {
    buf[at..at + 2].copy_from_slice(&v.to_le_bytes());
}

fn put_u32(buf: &mut [u8], at: usize, v: u32) {
    buf[at..at + 4].copy_from_slice(&v.to_le_bytes());
}

fn ptr(at: usize) -> u32 {
    u32::try_from(at).expect("an .ld file under 4 GiB")
}

/// The event block's offset, then the venue's, the vehicle's and the first channel record's.
pub const EVENT_AT: usize = HEAD_BYTES;
pub const VENUE_AT: usize = EVENT_AT + EVENT_SPAN;
pub const VEHICLE_AT: usize = VENUE_AT + VENUE_SPAN;
pub const META_AT: usize = VEHICLE_AT + VEHICLE_BYTES;

/// The `.ld` file for `info` and `channels` (at most 65535 of them, each at most 65535 samples a second).
///
/// # Panics
/// With more channels than that, or a file of 4 GiB or more.
#[must_use]
pub fn ld_bytes(info: &LdInfo, channels: &[LdChannel]) -> Vec<u8> {
    let count = u16::try_from(channels.len()).expect("at most 65535 channels");
    let data_at = META_AT + channels.len() * CHANNEL_META_BYTES;
    let total = data_at + channels.iter().map(|c| c.data.len() * 4).sum::<usize>();
    let mut b = vec![0u8; total];

    put_u32(&mut b, head::MARKER, 0x40);
    put_u32(&mut b, head::META_PTR, if channels.is_empty() { 0 } else { ptr(META_AT) });
    put_u32(&mut b, head::DATA_PTR, if channels.is_empty() { 0 } else { ptr(data_at) });
    put_u32(&mut b, head::EVENT_PTR, ptr(EVENT_AT));
    put_u16(&mut b, head::UNKNOWN_A, 2);
    put_u16(&mut b, head::UNKNOWN_A + 2, 0x4240);
    put_u16(&mut b, head::UNKNOWN_A + 4, 0x000F);
    put_u32(&mut b, head::DEVICE_SERIAL, 12007);
    put_text(&mut b, head::DEVICE_TYPE, 8, "ADL");
    put_u16(&mut b, head::DEVICE_VERSION, 420);
    put_u16(&mut b, head::UNKNOWN_B, 0x0080);
    put_u16(&mut b, head::CHANNEL_COUNT, count);
    put_u16(&mut b, head::CHANNEL_COUNT + 2, count);
    put_text(&mut b, head::DATE, 16, &info.date);
    put_text(&mut b, head::TIME, 16, &info.time);
    put_text(&mut b, head::DRIVER, 64, &info.driver);
    put_text(&mut b, head::VEHICLE, 64, &info.vehicle);
    put_text(&mut b, head::VENUE, 64, &info.venue);
    put_u32(&mut b, head::UNKNOWN_C, 0x00D2_0822);
    put_text(&mut b, head::SHORT_COMMENT, 64, &info.short_comment);

    put_text(&mut b, EVENT_AT + event::NAME, 64, &info.event);
    put_text(&mut b, EVENT_AT + event::SESSION, 64, &info.session);
    put_text(&mut b, EVENT_AT + event::COMMENT, 1024, &info.comment);
    put_u32(&mut b, EVENT_AT + event::VENUE_PTR, ptr(VENUE_AT));

    put_text(&mut b, VENUE_AT + venue::NAME, 64, &info.venue);
    put_u16(&mut b, VENUE_AT + venue::VEHICLE_PTR, u16::try_from(VEHICLE_AT).expect("the vehicle block in the first 64 KiB"));

    put_text(&mut b, VEHICLE_AT + vehicle::ID, 64, &info.vehicle);
    put_text(&mut b, VEHICLE_AT + vehicle::ID_AGAIN, 64, &info.vehicle);
    put_text(&mut b, VEHICLE_AT + vehicle::TYPE, 32, &info.vehicle_type);
    put_text(&mut b, VEHICLE_AT + vehicle::COMMENT, 32, &info.vehicle_comment);

    let mut data = data_at;
    for (i, c) in channels.iter().enumerate() {
        let at = META_AT + i * CHANNEL_META_BYTES;
        put_u32(&mut b, at + channel::PREV, if i == 0 { 0 } else { ptr(at - CHANNEL_META_BYTES) });
        put_u32(&mut b, at + channel::NEXT, if i + 1 == channels.len() { 0 } else { ptr(at + CHANNEL_META_BYTES) });
        put_u32(&mut b, at + channel::DATA_PTR, ptr(data));
        put_u32(&mut b, at + channel::COUNT, u32::try_from(c.data.len()).expect("under 4 Gi samples"));
        put_u16(&mut b, at + channel::ID, u16::try_from(i + 1).unwrap_or(u16::MAX));
        put_u16(&mut b, at + channel::KIND, KIND_FLOAT);
        put_u16(&mut b, at + channel::SIZE, 4);
        put_u16(&mut b, at + channel::RATE, c.rate_hz);
        put_u16(&mut b, at + channel::SHIFT, 0);
        put_u16(&mut b, at + channel::MUL, 1);
        put_u16(&mut b, at + channel::SCALE, 1);
        put_u16(&mut b, at + channel::DECIMALS, 0);
        put_text(&mut b, at + channel::NAME, 32, &c.name);
        put_text(&mut b, at + channel::SHORT, 8, &c.unit);
        put_text(&mut b, at + channel::UNIT, 12, &c.unit);
        for v in &c.data {
            b[data..data + 4].copy_from_slice(&v.to_le_bytes());
            data += 4;
        }
    }
    b
}

/// A lap beacon: microseconds from the log's start.
pub type BeaconUs = f64;

/// `v` as C's `%.17e` writes it (`1.25000000000000000e+07`), as the `.ldx` files MoTeC i2 writes have their times.
#[must_use]
pub fn sci17(v: f64) -> String {
    if v == 0.0 || !v.is_finite() {
        return "0.00000000000000000e+00".to_owned();
    }
    // Rust's `{:.17e}` is `1.25000000000000000e7`: the same digits, the exponent written its own way
    let s = format!("{v:.17e}");
    let (mantissa, exp) = s.split_once('e').unwrap_or((&s, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    format!("{mantissa}e{}{:02}", if exp < 0 { '-' } else { '+' }, exp.unsigned_abs())
}

/// `s` for an XML attribute: ASCII, with `&`, `<`, `>` and `"` escaped.
fn attr(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in ascii(s).chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c => out.push(c),
        }
    }
    out
}

/// The `.ldx` file: the lap beacons (µs from the log's start, in order) and the `details` strings, in order.
#[must_use]
pub fn ldx_text(beacons_us: &[BeaconUs], details: &[(String, String)]) -> String {
    let mut x = String::from("<?xml version=\"1.0\"?>\n<LDXFile Locale=\"English_United States.1252\" DefaultLocale=\"C\" Version=\"1.6\">\n <Layers>\n  <Layer>\n");
    if !beacons_us.is_empty() {
        x.push_str("   <MarkerBlock>\n    <MarkerGroup Name=\"Beacons\" Index=\"3\">\n");
        for (i, t) in beacons_us.iter().enumerate() {
            let _ = writeln!(x, "     <Marker Version=\"100\" ClassName=\"BCN\" Name=\"Manual.{}\" Flags=\"77\" Time=\"{}\"/>", i + 1, sci17(*t));
        }
        x.push_str("    </MarkerGroup>\n   </MarkerBlock>\n");
    }
    x.push_str("  </Layer>\n  <Details>\n");
    for (id, value) in details {
        let _ = writeln!(x, "   <String Id=\"{}\" Value=\"{}\"/>", attr(id), attr(value));
    }
    x.push_str("  </Details>\n </Layers>\n</LDXFile>\n");
    x
}

/// A lap time as the `.ldx` writes it: `M:SS.mmm`.
#[must_use]
pub fn lap_time_text(seconds: f64) -> String {
    #[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)]
    let ms = (seconds.max(0.0) * 1000.0).round() as u64;
    format!("{}:{:02}.{:03}", ms / 60_000, (ms / 1000) % 60, ms % 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u16_at(b: &[u8], at: usize) -> u16 {
        u16::from_le_bytes([b[at], b[at + 1]])
    }

    fn u32_at(b: &[u8], at: usize) -> u32 {
        u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
    }

    fn text_at(b: &[u8], at: usize, len: usize) -> String {
        let f = &b[at..at + len];
        String::from_utf8_lossy(&f[..f.iter().position(|&c| c == 0).unwrap_or(len)]).into_owned()
    }

    fn info() -> LdInfo {
        LdInfo {
            driver: "Zoë Ağaoğlu".to_owned(),
            vehicle: "LC-GT3".to_owned(),
            venue: "Autódromo Nürburg".to_owned(),
            event: "LibreCorsa".to_owned(),
            session: "Practice".to_owned(),
            comment: "A comment".to_owned(),
            short_comment: "3 laps".to_owned(),
            date: "21/12/2026".to_owned(),
            time: "14:03:22".to_owned(),
            vehicle_type: "Car".to_owned(),
            vehicle_comment: String::new(),
        }
    }

    #[test]
    fn the_blocks_sit_where_the_sample_has_them_and_point_at_each_other() {
        assert_eq!((EVENT_AT, VENUE_AT, VEHICLE_AT, META_AT), (1762, 2922, 4026, 4286));
        let ch = vec![
            LdChannel { name: "Speed".to_owned(), unit: "km/h".to_owned(), rate_hz: 100, data: vec![1.0, 2.5, -3.0] },
            LdChannel { name: "Force Feedback".to_owned(), unit: "%".to_owned(), rate_hz: 500, data: vec![0.25; 5] },
        ];
        let b = ld_bytes(&info(), &ch);
        assert_eq!(b.len(), META_AT + 2 * CHANNEL_META_BYTES + 8 * 4);
        assert_eq!(u32_at(&b, head::MARKER), 0x40);
        assert_eq!(u32_at(&b, head::EVENT_PTR) as usize, HEAD_BYTES);
        assert_eq!(u32_at(&b, head::META_PTR) as usize, META_AT);
        assert_eq!(u32_at(&b, head::DATA_PTR) as usize, META_AT + 2 * CHANNEL_META_BYTES);
        assert_eq!((u16_at(&b, head::CHANNEL_COUNT), u16_at(&b, head::CHANNEL_COUNT + 2)), (2, 2));
        assert_eq!(text_at(&b, head::DEVICE_TYPE, 8), "ADL");
        assert_eq!(text_at(&b, head::DATE, 16), "21/12/2026");
        assert_eq!(text_at(&b, head::TIME, 16), "14:03:22");
        assert_eq!(text_at(&b, head::DRIVER, 64), "Zoe Agaoglu", "accents dropped, ASCII kept");
        assert_eq!(text_at(&b, head::VENUE, 64), "Autodromo Nurburg");
        assert_eq!(text_at(&b, head::SHORT_COMMENT, 64), "3 laps");
        let ev = u32_at(&b, head::EVENT_PTR) as usize;
        assert_eq!(text_at(&b, ev + event::SESSION, 64), "Practice");
        // The venue and vehicle pointers read the same as 16 or 32 bits
        let ve = u32_at(&b, ev + event::VENUE_PTR) as usize;
        assert_eq!(usize::from(u16_at(&b, ev + event::VENUE_PTR)), ve);
        assert_eq!(text_at(&b, ve + venue::NAME, 64), "Autodromo Nurburg");
        let vh = usize::from(u16_at(&b, ve + venue::VEHICLE_PTR));
        assert_eq!(u32_at(&b, ve + venue::VEHICLE_PTR) as usize, vh);
        assert_eq!(text_at(&b, vh + vehicle::ID, 64), "LC-GT3");
        assert_eq!(text_at(&b, vh + vehicle::TYPE, 32), "Car");

        // The list, both ways, and each channel's samples
        let first = u32_at(&b, head::META_PTR) as usize;
        let second = u32_at(&b, first + channel::NEXT) as usize;
        assert_eq!(second, first + CHANNEL_META_BYTES);
        assert_eq!(u32_at(&b, first + channel::PREV), 0);
        assert_eq!(u32_at(&b, second + channel::PREV) as usize, first);
        assert_eq!(u32_at(&b, second + channel::NEXT), 0);
        assert_eq!(text_at(&b, first + channel::NAME, 32), "Speed");
        assert_eq!(text_at(&b, first + channel::UNIT, 12), "km/h");
        assert_eq!(text_at(&b, first + channel::SHORT, 8), "km/h");
        assert_eq!((u16_at(&b, first + channel::KIND), u16_at(&b, first + channel::SIZE)), (KIND_FLOAT, 4));
        assert_eq!(u16_at(&b, second + channel::RATE), 500);
        assert_eq!((u16_at(&b, first + channel::MUL), u16_at(&b, first + channel::SCALE)), (1, 1));
        let read = |rec: usize| -> Vec<f32> {
            let (at, n) = (u32_at(&b, rec + channel::DATA_PTR) as usize, u32_at(&b, rec + channel::COUNT) as usize);
            (0..n).map(|k| f32::from_le_bytes(b[at + 4 * k..at + 4 * k + 4].try_into().unwrap())).collect()
        };
        assert_eq!(read(first), vec![1.0, 2.5, -3.0]);
        assert_eq!(read(second), vec![0.25; 5]);
    }

    #[test]
    fn long_text_is_cut_and_keeps_a_nul() {
        let mut i = info();
        i.venue = "x".repeat(200);
        let ch = [LdChannel { name: "A channel name longer than thirty-two".to_owned(), unit: "unit-too-long".to_owned(), rate_hz: 10, data: vec![] }];
        let b = ld_bytes(&i, &ch);
        assert_eq!(text_at(&b, head::VENUE, 64).len(), 63);
        assert_eq!(text_at(&b, META_AT + channel::NAME, 32).len(), 31);
        assert_eq!(text_at(&b, META_AT + channel::SHORT, 8), "unit-to");
        assert_eq!(b.len(), META_AT + CHANNEL_META_BYTES, "a channel with no samples has no data");
    }

    #[test]
    fn ldx_beacons_and_details() {
        let x = ldx_text(&[12_500_000.0, 25_500_000.25], &[("Total Laps".to_owned(), "2".to_owned()), ("Venue".to_owned(), "Spa & <Francorchamps> \"GP\"".to_owned())]);
        assert!(x.starts_with("<?xml version=\"1.0\"?>\n<LDXFile "));
        assert!(x.contains("Name=\"Manual.1\" Flags=\"77\" Time=\"1.25000000000000000e+07\"/>"));
        assert!(x.contains("Name=\"Manual.2\" Flags=\"77\" Time=\"2.55000002500000000e+07\"/>"));
        assert!(x.contains("<String Id=\"Venue\" Value=\"Spa &amp; &lt;Francorchamps&gt; &quot;GP&quot;\"/>"));
        assert!(x.trim_end().ends_with("</LDXFile>"));
        assert!(!ldx_text(&[], &[]).contains("MarkerBlock"), "no beacons, no marker block");
    }

    #[test]
    fn numbers_as_the_ldx_writes_them() {
        assert_eq!(sci17(12_500_000.0), "1.25000000000000000e+07");
        assert_eq!(sci17(0.5), "5.00000000000000000e-01");
        assert_eq!(sci17(0.0), "0.00000000000000000e+00");
        assert_eq!(lap_time_text(83.4564), "1:23.456");
        assert_eq!(lap_time_text(11.0), "0:11.000");
        assert_eq!(lap_time_text(3600.0), "60:00.000");
    }

    #[test]
    fn ascii_spelling() {
        assert_eq!(ascii("Großer Preis · İstanbul Şükrü"), "Grosser Preis ? Istanbul Sukru");
        assert_eq!(ascii("Tab\there"), "Tab here");
        assert_eq!(ascii("鈴鹿"), "??");
    }
}
