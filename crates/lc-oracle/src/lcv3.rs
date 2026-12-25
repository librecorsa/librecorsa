//! `.lcv3` trace reader, matching `scripts/oracle/trace-format.ts` (`readLcv3` +
//! `verifyLcv3`).
//!
//! ```text
//! off size field
//!   0   4  magic "LCV3"
//!   4   4  version (u32 = 1)
//!   8   8  fixed_dt_s (f64)
//!  16   4  substeps (u32)
//!  20   4  car_count (u32)
//!  24   4  frame_count (u32)
//!  28   4  channel_count (u32)
//!  32  32  scenario_id (ASCII, NUL-padded)
//!  64   4  channel_table_bytes (u32)
//!  68   4  data_offset (u32) = align8(72 + channel_table_bytes)
//!  72   …  channel names joined by '\n', then NUL padding to data_offset
//!  data_offset: f64 records, [frame][car][channel], little-endian
//! ```
//!
//! The file must end exactly after the last record. Every value must be finite.

use std::fmt;
use std::path::Path;

/// File magic.
pub const LCV3_MAGIC: &[u8; 4] = b"LCV3";
/// Format version this reader accepts.
pub const LCV3_VERSION: u32 = 1;
/// Bytes before the channel table.
pub const LCV3_FIXED_HEADER_BYTES: usize = 72;
/// The fixed step every trace must carry (s).
pub const LCV3_FIXED_DT_S: f64 = 0.002;
/// The substeps every trace must carry.
pub const LCV3_SUBSTEPS: u32 = 4;

/// Why a trace was rejected.
#[derive(Debug)]
pub enum Lcv3Error {
    Io(std::io::Error),
    /// Fewer bytes than the fixed header.
    ShortHeader { len: usize },
    BadMagic([u8; 4]),
    UnsupportedVersion(u32),
    /// `data_offset` is not `align8(72 + channel_table_bytes)`, or the table
    /// runs past the end of the file.
    BadDataOffset { data_offset: u32, table_bytes: u32 },
    /// The channel table or scenario id is not ASCII.
    NonAscii,
    ChannelCount { names: usize, header: u32 },
    /// The file length is not `data_offset + frames * cars * channels * 8`.
    LengthMismatch { len: u64, want: u64 },
    /// A NaN or infinite value at (frame, car, channel).
    NonFinite { frame: usize, car: usize, channel: String, value: f64 },
    /// `fixed_dt_s` is not 0.002.
    FixedDt(f64),
    /// `substeps` is not 4.
    Substeps(u32),
    /// No frames or no cars.
    Empty,
}

impl fmt::Display for Lcv3Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(e) => write!(f, "lcv3: {e}"),
            Self::ShortHeader { len } => write!(f, "lcv3: {len} bytes, shorter than the header"),
            Self::BadMagic(m) => write!(f, "lcv3: bad magic {m:?}"),
            Self::UnsupportedVersion(v) => write!(f, "lcv3: unsupported version {v}"),
            Self::BadDataOffset { data_offset, table_bytes } => {
                write!(f, "lcv3: data offset {data_offset} does not follow a {table_bytes}-byte channel table")
            }
            Self::NonAscii => write!(f, "lcv3: channel table or scenario id is not ASCII"),
            Self::ChannelCount { names, header } => write!(f, "lcv3: {names} channel names, header says {header}"),
            Self::LengthMismatch { len, want } => write!(f, "lcv3: {len} bytes, want {want}"),
            Self::NonFinite { frame, car, channel, value } => {
                write!(f, "lcv3: non-finite {channel} = {value} at frame {frame} car {car}")
            }
            Self::FixedDt(dt) => write!(f, "lcv3: fixed_dt_s {dt} != {LCV3_FIXED_DT_S}"),
            Self::Substeps(n) => write!(f, "lcv3: substeps {n} != {LCV3_SUBSTEPS}"),
            Self::Empty => write!(f, "lcv3: empty trace"),
        }
    }
}

impl std::error::Error for Lcv3Error {}

impl From<std::io::Error> for Lcv3Error {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e)
    }
}

/// The parsed header.
#[derive(Clone, Debug, PartialEq)]
pub struct Lcv3Header {
    pub version: u32,
    pub fixed_dt_s: f64,
    pub substeps: u32,
    pub car_count: usize,
    pub frame_count: usize,
    pub channel_count: usize,
    pub scenario_id: String,
    pub channels: Vec<String>,
    pub data_offset: usize,
}

/// A whole trace in memory.
#[derive(Clone, Debug, PartialEq)]
pub struct Lcv3Trace {
    pub header: Lcv3Header,
    /// `[frame][car][channel]`, `frame_count * car_count * channel_count` values.
    pub data: Vec<f64>,
}

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn f64_at(b: &[u8], o: usize) -> f64 {
    let mut w = [0u8; 8];
    w.copy_from_slice(&b[o..o + 8]);
    f64::from_le_bytes(w)
}

const fn align8(n: u64) -> u64 {
    (n + 7) & !7
}

impl Lcv3Trace {
    /// Parses and validates a trace: the structure `readLcv3` checks, every
    /// value finite, then the fixed step, substeps and non-empty checks of
    /// `verifyLcv3`. Never panics on malformed input.
    ///
    /// # Errors
    /// The first fault found, as an [`Lcv3Error`].
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, Lcv3Error> {
        if bytes.len() < LCV3_FIXED_HEADER_BYTES {
            return Err(Lcv3Error::ShortHeader { len: bytes.len() });
        }
        if &bytes[0..4] != LCV3_MAGIC {
            return Err(Lcv3Error::BadMagic([bytes[0], bytes[1], bytes[2], bytes[3]]));
        }
        let version = u32_at(bytes, 4);
        if version != LCV3_VERSION {
            return Err(Lcv3Error::UnsupportedVersion(version));
        }
        let fixed_dt_s = f64_at(bytes, 8);
        let substeps = u32_at(bytes, 16);
        let car_count = u32_at(bytes, 20);
        let frame_count = u32_at(bytes, 24);
        let channel_count = u32_at(bytes, 28);
        let id_raw = &bytes[32..64];
        let id_end = id_raw.iter().rposition(|&b| b != 0).map_or(0, |i| i + 1);
        let id = &id_raw[..id_end];
        let table_bytes = u32_at(bytes, 64);
        let data_offset_raw = u32_at(bytes, 68);
        let table_end = LCV3_FIXED_HEADER_BYTES as u64 + u64::from(table_bytes);
        if u64::from(data_offset_raw) != align8(table_end) || u64::from(data_offset_raw) > bytes.len() as u64 {
            return Err(Lcv3Error::BadDataOffset { data_offset: data_offset_raw, table_bytes });
        }
        // data_offset <= bytes.len(), so it and the table end fit usize.
        let data_offset = data_offset_raw as usize;
        let table = &bytes[LCV3_FIXED_HEADER_BYTES..LCV3_FIXED_HEADER_BYTES + table_bytes as usize];
        if !table.is_ascii() || !id.is_ascii() {
            return Err(Lcv3Error::NonAscii);
        }
        let scenario_id = String::from_utf8_lossy(id).into_owned();
        let channels: Vec<String> = String::from_utf8_lossy(table).split('\n').map(str::to_owned).collect();
        if channels.len() as u64 != u64::from(channel_count) {
            return Err(Lcv3Error::ChannelCount { names: channels.len(), header: channel_count });
        }
        let want = u64::from(frame_count)
            .checked_mul(u64::from(car_count))
            .and_then(|x| x.checked_mul(u64::from(channel_count)))
            .and_then(|n| n.checked_mul(8))
            .and_then(|x| x.checked_add(u64::from(data_offset_raw)))
            .unwrap_or(u64::MAX);
        if bytes.len() as u64 != want {
            return Err(Lcv3Error::LengthMismatch { len: bytes.len() as u64, want });
        }
        // The length check bounds n by the file size, so these fit usize.
        let (cars, frames, nch) = (car_count as usize, frame_count as usize, channel_count as usize);
        let mut data = Vec::with_capacity((bytes.len() - data_offset) / 8);
        for (i, rec) in bytes[data_offset..].chunks_exact(8).enumerate() {
            let v = f64_at(rec, 0);
            if !v.is_finite() {
                let ch = i % nch;
                let fc = i / nch;
                return Err(Lcv3Error::NonFinite { frame: fc / cars, car: fc % cars, channel: channels[ch].clone(), value: v });
            }
            data.push(v);
        }
        if fixed_dt_s.to_bits() != LCV3_FIXED_DT_S.to_bits() {
            return Err(Lcv3Error::FixedDt(fixed_dt_s));
        }
        if substeps != LCV3_SUBSTEPS {
            return Err(Lcv3Error::Substeps(substeps));
        }
        if frames == 0 || cars == 0 {
            return Err(Lcv3Error::Empty);
        }
        let header = Lcv3Header {
            version,
            fixed_dt_s,
            substeps,
            car_count: cars,
            frame_count: frames,
            channel_count: nch,
            scenario_id,
            channels,
            data_offset,
        };
        Ok(Self { header, data })
    }

    /// Reads and parses a trace file.
    ///
    /// # Errors
    /// An I/O error or any [`Lcv3Trace::from_bytes`] fault.
    pub fn from_file(path: impl AsRef<Path>) -> Result<Self, Lcv3Error> {
        Self::from_bytes(&std::fs::read(path)?)
    }

    /// Index of a channel by name.
    #[must_use]
    pub fn channel_index(&self, name: &str) -> Option<usize> {
        self.header.channels.iter().position(|c| c == name)
    }

    /// Flat index of (frame, car, channel) in [`Lcv3Trace::data`].
    #[must_use]
    pub const fn index(&self, frame: usize, car: usize, channel: usize) -> usize {
        (frame * self.header.car_count + car) * self.header.channel_count + channel
    }

    /// The value at (frame, car, channel index).
    #[must_use]
    pub fn get(&self, frame: usize, car: usize, channel: usize) -> f64 {
        self.data[self.index(frame, car, channel)]
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A minimal valid trace: 2 frames, 1 car, channels a/b.
    pub(crate) fn tiny() -> Vec<u8> {
        let table = b"a\nb";
        let data_offset = align8((LCV3_FIXED_HEADER_BYTES + table.len()) as u64) as usize;
        let mut b = vec![0u8; data_offset];
        b[0..4].copy_from_slice(LCV3_MAGIC);
        b[4..8].copy_from_slice(&1u32.to_le_bytes());
        b[8..16].copy_from_slice(&0.002f64.to_le_bytes());
        b[16..20].copy_from_slice(&4u32.to_le_bytes());
        b[20..24].copy_from_slice(&1u32.to_le_bytes());
        b[24..28].copy_from_slice(&2u32.to_le_bytes());
        b[28..32].copy_from_slice(&2u32.to_le_bytes());
        b[32..36].copy_from_slice(b"tiny");
        b[64..68].copy_from_slice(&(table.len() as u32).to_le_bytes());
        b[68..72].copy_from_slice(&(data_offset as u32).to_le_bytes());
        b[72..72 + table.len()].copy_from_slice(table);
        for v in [1.0f64, 2.0, 3.0, 4.0] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b
    }

    #[test]
    fn parses_a_minimal_trace() {
        let t = Lcv3Trace::from_bytes(&tiny()).unwrap();
        assert_eq!(t.header.scenario_id, "tiny");
        assert_eq!(t.header.channels, ["a", "b"]);
        assert_eq!(t.header.data_offset, 80);
        assert_eq!(t.get(1, 0, t.channel_index("a").unwrap()), 3.0);
    }

    #[test]
    fn rejects_malformed_traces() {
        let good = tiny();
        let err = |b: &[u8]| Lcv3Trace::from_bytes(b).unwrap_err();
        assert!(matches!(err(&good[..71]), Lcv3Error::ShortHeader { len: 71 }));
        let mut b = good.clone();
        b[3] = b'4';
        assert!(matches!(err(&b), Lcv3Error::BadMagic(_)));
        let mut b = good.clone();
        b[4] = 2;
        assert!(matches!(err(&b), Lcv3Error::UnsupportedVersion(2)));
        let mut b = good.clone();
        b[68] = 88;
        assert!(matches!(err(&b), Lcv3Error::BadDataOffset { .. }));
        // A channel table that runs past the end of the file.
        let mut b = good[..72].to_vec();
        b[64..68].copy_from_slice(&1000u32.to_le_bytes());
        b[68..72].copy_from_slice(&1072u32.to_le_bytes());
        assert!(matches!(err(&b), Lcv3Error::BadDataOffset { .. }));
        let mut b = good.clone();
        b[28] = 3;
        assert!(matches!(err(&b), Lcv3Error::ChannelCount { names: 2, header: 3 }));
        // Length mismatches: one byte short, one record extra, frame count lies.
        assert!(matches!(err(&good[..good.len() - 1]), Lcv3Error::LengthMismatch { .. }));
        let mut b = good.clone();
        b.extend_from_slice(&5.0f64.to_le_bytes());
        assert!(matches!(err(&b), Lcv3Error::LengthMismatch { .. }));
        let mut b = good.clone();
        b[24..28].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(matches!(err(&b), Lcv3Error::LengthMismatch { .. }));
        // Non-finite values, located.
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut b = good.clone();
            let o = b.len() - 8;
            b[o..].copy_from_slice(&bad.to_le_bytes());
            match err(&b) {
                Lcv3Error::NonFinite { frame, car, channel, .. } => assert_eq!((frame, car, channel.as_str()), (1, 0, "b")),
                e => panic!("{e}"),
            }
        }
        let mut b = good.clone();
        b[8..16].copy_from_slice(&0.001f64.to_le_bytes());
        assert!(matches!(err(&b), Lcv3Error::FixedDt(_)));
        let mut b = good.clone();
        b[16] = 2;
        assert!(matches!(err(&b), Lcv3Error::Substeps(2)));
        let mut b = good[..80].to_vec();
        b[24..28].copy_from_slice(&0u32.to_le_bytes());
        assert!(matches!(err(&b), Lcv3Error::Empty));
        let mut b = good.clone();
        b[72] = 0xff;
        assert!(matches!(err(&b), Lcv3Error::NonAscii));
    }
}
