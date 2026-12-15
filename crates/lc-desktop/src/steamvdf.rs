//! Steam's binary VDF (KeyValues), as `userdata/<account>/config/shortcuts.vdf` is written (`launcher/steamvdf.go`).
//!
//! A field is its type's byte, its key (NUL-terminated), then its value. A map's fields follow it up to an end byte.
//! The file is the root map's fields and its end byte.
//!
//! Every field is kept as it was read, its key and value as bytes, and written back the same: a file read and written
//! with nothing changed is the same file, byte for byte, whatever fields and types Steam (or another tool) put in it.
//! A type this reader doesn't know has no known length, so a file holding one is refused rather than guessed at.

use std::borrow::Cow;
use std::fmt;

/// A map: its fields follow, up to an end byte.
pub const MAP: u8 = 0x00;
/// A string, NUL-terminated.
pub const STRING: u8 = 0x01;
/// A 32-bit integer, little-endian.
pub const INT32: u8 = 0x02;
/// A 32-bit float.
pub const FLOAT32: u8 = 0x03;
/// A pointer, 32 bits.
pub const POINTER: u8 = 0x04;
/// A wide string: UTF-16LE up to a NUL code unit.
pub const WIDE: u8 = 0x05;
/// A colour, 4 bytes.
pub const COLOR: u8 = 0x06;
/// A 64-bit unsigned integer.
pub const UINT64: u8 = 0x07;
/// The end of a map.
pub const END: u8 = 0x08;
/// A 64-bit signed integer.
pub const INT64: u8 = 0x0A;
/// The end of a map, as some writers spell it.
pub const END_ALT: u8 = 0x0B;
/// How deep maps may nest.
pub const MAX_DEPTH: usize = 64;
/// How many fields a file may hold.
pub const MAX_FIELDS: usize = 1_000_000;

/// Why a file isn't one this reader takes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VdfError(String);

impl VdfError {
    /// An error saying what is wrong with the file.
    #[must_use]
    pub fn new(detail: impl Into<String>) -> Self {
        Self(detail.into())
    }
}

impl fmt::Display for VdfError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "not a binary VDF file Steam wrote: {}", self.0)
    }
}

impl std::error::Error for VdfError {}

/// One field: its type, key and value as stored (a string's without its NUL, a wide string's with its NUL unit), or
/// a map's fields and the byte that ended it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Node {
    /// The type's byte.
    pub kind: u8,
    /// The key, as stored (no NUL).
    pub key: Vec<u8>,
    /// The value of anything but a map.
    pub raw: Vec<u8>,
    /// A map's fields.
    pub fields: Vec<Node>,
    /// The byte that ended a map (0 for a new one: written as [`END`]).
    pub end: u8,
}

impl Node {
    /// A new map with no fields.
    #[must_use]
    pub fn map(key: &str) -> Self {
        Self { kind: MAP, key: key.as_bytes().to_vec(), raw: Vec::new(), fields: Vec::new(), end: END }
    }

    /// A string's value as bytes (empty for any other type).
    #[must_use]
    pub fn str_bytes(&self) -> &[u8] {
        if self.kind == STRING { &self.raw } else { &[] }
    }

    /// A string's value as text, bytes that aren't UTF-8 replaced ("" for any other type).
    #[must_use]
    pub fn str(&self) -> Cow<'_, str> {
        String::from_utf8_lossy(self.str_bytes())
    }

    /// A 32-bit field's value (an integer, a colour or a pointer).
    #[must_use]
    pub fn u32(&self) -> Option<u32> {
        if !matches!(self.kind, INT32 | COLOR | POINTER) {
            return None;
        }
        let b: [u8; 4] = self.raw.as_slice().try_into().ok()?;
        Some(u32::from_le_bytes(b))
    }
}

/// A whole file: the root's fields, the byte that ended them (none when the file just stops), and anything after it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct File {
    /// The root's fields.
    pub fields: Vec<Node>,
    /// The byte that ended them, when `has_end`.
    pub end: u8,
    /// Whether the root had an end byte.
    pub has_end: bool,
    /// What came after the root's end, kept as it was.
    pub trailer: Vec<u8>,
}

impl File {
    /// The file as it is to be written.
    #[must_use]
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        write_fields(&mut out, &self.fields);
        if self.has_end {
            out.push(self.end);
        }
        out.extend_from_slice(&self.trailer);
        out
    }
}

struct Reader<'a> {
    b: &'a [u8],
    pos: usize,
    fields: usize,
}

impl<'a> Reader<'a> {
    fn cstring(&mut self) -> Result<&'a [u8], VdfError> {
        let rest = &self.b[self.pos..];
        let Some(end) = rest.iter().position(|&c| c == 0) else {
            return Err(VdfError::new(format!("a string with no end at byte {}", self.pos)));
        };
        self.pos += end + 1;
        Ok(&rest[..end])
    }

    fn fixed(&mut self, n: usize) -> Result<&'a [u8], VdfError> {
        if self.b.len() - self.pos < n {
            return Err(VdfError::new(format!("cut short at byte {}", self.pos)));
        }
        let v = &self.b[self.pos..self.pos + n];
        self.pos += n;
        Ok(v)
    }

    /// Fields up to an end byte (returned), or, at the top (depth 0), to the file's end (no end byte).
    fn fields_until_end(&mut self, depth: usize) -> Result<(Vec<Node>, Option<u8>), VdfError> {
        if depth > MAX_DEPTH {
            return Err(VdfError::new("maps nested too deep"));
        }
        let mut fields = Vec::new();
        loop {
            let Some(&t) = self.b.get(self.pos) else {
                if depth == 0 {
                    return Ok((fields, None));
                }
                return Err(VdfError::new("a map with no end"));
            };
            self.pos += 1;
            if t == END || t == END_ALT {
                return Ok((fields, Some(t)));
            }
            self.fields += 1;
            if self.fields > MAX_FIELDS {
                return Err(VdfError::new("too many fields"));
            }
            let key = self.cstring()?.to_vec();
            let mut n = Node { kind: t, key, raw: Vec::new(), fields: Vec::new(), end: 0 };
            match t {
                MAP => {
                    let (fields, end) = self.fields_until_end(depth + 1)?;
                    n.fields = fields;
                    n.end = end.unwrap_or(END);
                }
                STRING => n.raw = self.cstring()?.to_vec(),
                INT32 | FLOAT32 | POINTER | COLOR => n.raw = self.fixed(4)?.to_vec(),
                UINT64 | INT64 => n.raw = self.fixed(8)?.to_vec(),
                WIDE => {
                    // UTF-16LE up to a NUL code unit, which is kept with it
                    let start = self.pos;
                    while self.fixed(2)? != [0, 0] {}
                    n.raw = self.b[start..self.pos].to_vec();
                }
                _ => return Err(VdfError::new(format!("a field of type {t:#x}, which this reader doesn't know"))),
            }
            fields.push(n);
        }
    }
}

/// Reads a binary VDF file. A file that just stops after the root's fields (no end byte), and bytes after the root's
/// end, are taken as they are and written back so.
///
/// # Errors
/// A type this reader doesn't know, a value cut short, a map with no end, maps nested deeper than [`MAX_DEPTH`] or
/// more than [`MAX_FIELDS`] fields.
pub fn parse(b: &[u8]) -> Result<File, VdfError> {
    let mut r = Reader { b, pos: 0, fields: 0 };
    let (fields, end) = r.fields_until_end(0)?;
    Ok(File { fields, end: end.unwrap_or(0), has_end: end.is_some(), trailer: b[r.pos..].to_vec() })
}

/// Writes fields as they are stored, a map's with its end byte.
pub fn write_fields(out: &mut Vec<u8>, fields: &[Node]) {
    for n in fields {
        out.push(n.kind);
        out.extend_from_slice(&n.key);
        out.push(0);
        match n.kind {
            MAP => {
                write_fields(out, &n.fields);
                out.push(if n.end == 0 { END } else { n.end });
            }
            STRING => {
                out.extend_from_slice(&n.raw);
                out.push(0);
            }
            _ => out.extend_from_slice(&n.raw),
        }
    }
}

/// Whether two byte strings are equal without regard to case, as Go's `strings.EqualFold` compares them: letter by
/// letter under Unicode's case mapping when both are UTF-8 (older files say "appname", "exe"), ASCII letters only
/// otherwise.
#[must_use]
pub fn eq_fold(a: &[u8], b: &[u8]) -> bool {
    let (Ok(a), Ok(b)) = (std::str::from_utf8(a), std::str::from_utf8(b)) else {
        return a.eq_ignore_ascii_case(b);
    };
    let (mut x, mut y) = (a.chars(), b.chars());
    loop {
        match (x.next(), y.next()) {
            (None, None) => return true,
            (Some(c), Some(d)) => {
                if c != d && !c.to_lowercase().eq(d.to_lowercase()) && !c.to_uppercase().eq(d.to_uppercase()) {
                    return false;
                }
            }
            _ => return false,
        }
    }
}

/// Where the first field whose key is `key` is, matched without regard to case.
#[must_use]
pub fn position(fields: &[Node], key: &str) -> Option<usize> {
    fields.iter().position(|n| eq_fold(&n.key, key.as_bytes()))
}

/// The first field whose key is `key`, matched without regard to case.
#[must_use]
pub fn field<'a>(fields: &'a [Node], key: &str) -> Option<&'a Node> {
    position(fields, key).map(|i| &fields[i])
}

/// The first field whose key is `key`, to change.
pub fn field_mut<'a>(fields: &'a mut [Node], key: &str) -> Option<&'a mut Node> {
    position(fields, key).map(move |i| &mut fields[i])
}

/// `fields[key]` as a string's bytes (empty when it isn't there or isn't a string).
#[must_use]
pub fn field_str<'a>(fields: &'a [Node], key: &str) -> &'a [u8] {
    field(fields, key).map_or(&[], Node::str_bytes)
}

/// `fields[key]` as a 32-bit value.
#[must_use]
pub fn field_u32(fields: &[Node], key: &str) -> Option<u32> {
    field(fields, key).and_then(Node::u32)
}

/// A new string field.
#[must_use]
pub fn string_field(key: &str, value: &[u8]) -> Node {
    Node { kind: STRING, key: key.as_bytes().to_vec(), raw: value.to_vec(), fields: Vec::new(), end: 0 }
}

/// A new 32-bit integer field.
#[must_use]
pub fn int32_field(key: &str, value: u32) -> Node {
    Node { kind: INT32, key: key.as_bytes().to_vec(), raw: value.to_le_bytes().to_vec(), fields: Vec::new(), end: 0 }
}

/// Sets `fields[key]` to a string: in place when it is there as a string, else where a field of that key and
/// another type is (keeping its key's spelling), else appended.
pub fn set_string(fields: &mut Vec<Node>, key: &str, value: &[u8]) {
    if let Some(n) = field_mut(fields, key).filter(|n| n.kind == STRING) {
        n.raw = value.to_vec();
        return;
    }
    replace_or_append(fields, string_field(key, value));
}

/// Sets `fields[key]` to a 32-bit integer: in place when it is there as one, else as [`set_string`] does.
pub fn set_int32(fields: &mut Vec<Node>, key: &str, value: u32) {
    if let Some(n) = field_mut(fields, key).filter(|n| n.kind == INT32) {
        n.raw = value.to_le_bytes().to_vec();
        return;
    }
    replace_or_append(fields, int32_field(key, value));
}

/// Puts `n` where a field of its key is, keeping that one's spelling, else at the end.
pub fn replace_or_append(fields: &mut Vec<Node>, mut n: Node) {
    if let Some(old) = fields.iter_mut().find(|old| eq_fold(&old.key, &n.key)) {
        n.key = std::mem::take(&mut old.key);
        *old = n;
    } else {
        fields.push(n);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fold() {
        assert!(eq_fold(b"AppName", b"appname"));
        assert!(eq_fold("ΣΑΣ".as_bytes(), "σας".as_bytes()));
        assert!(eq_fold("\u{212A}".as_bytes(), b"k"));
        assert!(!eq_fold("İ".as_bytes(), b"i"));
        assert!(!eq_fold(b"exe", b"exe2"));
        assert!(eq_fold(b"EXE\xff", b"exe\xff"));
    }

    #[test]
    fn values() {
        let n = int32_field("x", 0x0102_0304);
        assert_eq!(n.raw, [4, 3, 2, 1]);
        assert_eq!(n.u32(), Some(0x0102_0304));
        assert_eq!(n.str(), "");
        let s = string_field("s", b"v");
        assert_eq!((s.str().as_ref(), s.u32()), ("v", None));
        let f = Node { kind: FLOAT32, key: b"f".to_vec(), raw: vec![0; 4], fields: Vec::new(), end: 0 };
        assert_eq!(f.u32(), None);
    }

    #[test]
    fn end_alt_and_new_map_end() {
        let b = [MAP, b'm', 0, STRING, b'k', 0, b'v', 0, END_ALT, END_ALT];
        let f = parse(&b).unwrap();
        assert_eq!((f.fields[0].end, f.end), (END_ALT, END_ALT));
        assert_eq!(f.to_bytes(), b);
        let mut out = Vec::new();
        let mut m = Node::map("m");
        m.end = 0;
        write_fields(&mut out, &[m]);
        assert_eq!(out, [MAP, b'm', 0, END]);
    }

    #[test]
    fn too_many_fields() {
        let mut b = Vec::new();
        for _ in 0..=MAX_FIELDS {
            b.extend_from_slice(&[INT32, 0, 0, 0, 0, 0]);
        }
        assert_eq!(parse(&b).unwrap_err(), VdfError::new("too many fields"));
        b.truncate(b.len() - 6);
        assert_eq!(parse(&b).unwrap().fields.len(), MAX_FIELDS);
    }

    #[test]
    fn cut_wide_string() {
        assert!(parse(&[WIDE, b'w', 0, b'h', 0, b'i']).is_err());
        assert!(parse(&[WIDE, b'w', 0, b'h', 0]).is_err());
    }
}
