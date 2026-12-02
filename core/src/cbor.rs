//! The restricted deterministic CBOR profile (FORMAT.md section 3).
//!
//! Four types only: unsigned integers, byte strings, arrays and maps whose keys are unsigned
//! integers in strictly ascending order. Every integer and length is written in its shortest form
//! and every length is definite. Under those rules a value has exactly one encoding, and
//! [`decode`] accepts that encoding and nothing else (design section 4.1, R2).

use std::fmt;

/// How deeply arrays and maps may nest. A record body is depth 0.
pub const MAX_DEPTH: usize = 16;

/// A value of the profile.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Value {
    /// An unsigned integer.
    Uint(u64),
    /// A byte string.
    Bytes(Vec<u8>),
    /// An array.
    Array(Vec<Value>),
    /// A map with unsigned integer keys. Decoding yields the entries in strictly ascending key
    /// order.
    Map(Vec<(u64, Value)>),
}

/// Why bytes are not a value of the profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CborError {
    /// The input ends inside a value, or declares a length longer than what is left.
    Truncated,
    /// Bytes follow the value.
    TrailingBytes,
    /// A type outside the profile: a negative integer, text, a tag, a float or a simple value.
    /// Holds the CBOR major type.
    UnsupportedType(u8),
    /// An integer or length that is not in its shortest form.
    NotShortest,
    /// An indefinite length, or a reserved length code.
    IndefiniteLength,
    /// A map key that is not an unsigned integer.
    KeyNotUint,
    /// Map keys that are not in strictly ascending order (this covers a repeated key).
    KeysNotAscending,
    /// Nesting deeper than [`MAX_DEPTH`].
    TooDeep,
}

impl fmt::Display for CborError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = match self {
            CborError::Truncated => "the input ends inside a value",
            CborError::TrailingBytes => "bytes follow the value",
            CborError::UnsupportedType(_) => "a type outside the profile",
            CborError::NotShortest => "an integer or length not in its shortest form",
            CborError::IndefiniteLength => "an indefinite or reserved length",
            CborError::KeyNotUint => "a map key that is not an unsigned integer",
            CborError::KeysNotAscending => "map keys not in strictly ascending order",
            CborError::TooDeep => "nesting too deep",
        };
        f.write_str(text)
    }
}

impl std::error::Error for CborError {}

const MAJOR_UINT: u8 = 0;
const MAJOR_BYTES: u8 = 2;
const MAJOR_ARRAY: u8 = 4;
const MAJOR_MAP: u8 = 5;

/// Write a CBOR head: the major type and its argument, in the shortest form.
fn write_head(out: &mut Vec<u8>, major: u8, argument: u64) {
    let top = major << 5;
    if argument < 24 {
        out.push(top | argument as u8);
    } else if argument <= 0xff {
        out.push(top | 24);
        out.push(argument as u8);
    } else if argument <= 0xffff {
        out.push(top | 25);
        out.extend_from_slice(&(argument as u16).to_be_bytes());
    } else if argument <= 0xffff_ffff {
        out.push(top | 26);
        out.extend_from_slice(&(argument as u32).to_be_bytes());
    } else {
        out.push(top | 27);
        out.extend_from_slice(&argument.to_be_bytes());
    }
}

fn encode_into(value: &Value, out: &mut Vec<u8>) {
    match value {
        Value::Uint(n) => write_head(out, MAJOR_UINT, *n),
        Value::Bytes(bytes) => {
            write_head(out, MAJOR_BYTES, bytes.len() as u64);
            out.extend_from_slice(bytes);
        }
        Value::Array(items) => {
            write_head(out, MAJOR_ARRAY, items.len() as u64);
            for item in items {
                encode_into(item, out);
            }
        }
        Value::Map(entries) => {
            assert!(
                entries.windows(2).all(|pair| pair[0].0 < pair[1].0),
                "map keys must be strictly ascending"
            );
            write_head(out, MAJOR_MAP, entries.len() as u64);
            for (key, item) in entries {
                write_head(out, MAJOR_UINT, *key);
                encode_into(item, out);
            }
        }
    }
}

/// The one encoding of a value. Map entries must already be in strictly ascending key order,
/// which every value this crate builds or decodes is; a map that is not panics.
pub fn encode(value: &Value) -> Vec<u8> {
    let mut out = Vec::new();
    encode_into(value, &mut out);
    out
}

/// Decode exactly one value that fills the whole input.
pub fn decode(bytes: &[u8]) -> Result<Value, CborError> {
    let mut reader = Reader { bytes, position: 0 };
    let value = reader.value(0)?;
    reader.finish()?;
    Ok(value)
}

/// A strict reader over profile bytes.
struct Reader<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl<'a> Reader<'a> {
    fn remaining(&self) -> usize {
        self.bytes.len() - self.position
    }

    fn finish(&self) -> Result<(), CborError> {
        if self.remaining() == 0 {
            Ok(())
        } else {
            Err(CborError::TrailingBytes)
        }
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8], CborError> {
        if count > self.remaining() {
            return Err(CborError::Truncated);
        }
        let slice = &self.bytes[self.position..self.position + count];
        self.position += count;
        Ok(slice)
    }

    /// Read a head and insist on the shortest form.
    fn head(&mut self) -> Result<(u8, u64), CborError> {
        let first = self.take(1)?[0];
        let major = first >> 5;
        // Text, tags, floats and simple values: refused before their argument is read, so a
        // float's bits are never judged as a length.
        if matches!(major, 3 | 6 | 7) {
            return Err(CborError::UnsupportedType(major));
        }
        let argument = match first & 0x1f {
            small @ 0..=23 => u64::from(small),
            24 => {
                let value = u64::from(self.take(1)?[0]);
                if value < 24 {
                    return Err(CborError::NotShortest);
                }
                value
            }
            25 => {
                let raw = self.take(2)?;
                let value = u64::from(u16::from_be_bytes([raw[0], raw[1]]));
                if value <= 0xff {
                    return Err(CborError::NotShortest);
                }
                value
            }
            26 => {
                let raw = self.take(4)?;
                let value = u64::from(u32::from_be_bytes([raw[0], raw[1], raw[2], raw[3]]));
                if value <= 0xffff {
                    return Err(CborError::NotShortest);
                }
                value
            }
            27 => {
                let raw = self.take(8)?;
                let mut wide = [0u8; 8];
                wide.copy_from_slice(raw);
                let value = u64::from_be_bytes(wide);
                if value <= 0xffff_ffff {
                    return Err(CborError::NotShortest);
                }
                value
            }
            _ => return Err(CborError::IndefiniteLength),
        };
        Ok((major, argument))
    }

    /// A count of items that each take at least `least` bytes. Checking it against what is left
    /// keeps a hostile length from reserving memory.
    fn count(&self, count: u64, least: usize) -> Result<usize, CborError> {
        let count = usize::try_from(count).map_err(|_| CborError::Truncated)?;
        match count.checked_mul(least) {
            Some(bytes) if bytes <= self.remaining() => Ok(count),
            _ => Err(CborError::Truncated),
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value, CborError> {
        if depth > MAX_DEPTH {
            return Err(CborError::TooDeep);
        }
        let (major, argument) = self.head()?;
        match major {
            MAJOR_UINT => Ok(Value::Uint(argument)),
            MAJOR_BYTES => {
                let length = self.count(argument, 1)?;
                Ok(Value::Bytes(self.take(length)?.to_vec()))
            }
            MAJOR_ARRAY => {
                let count = self.count(argument, 1)?;
                let mut items = Vec::new();
                for _ in 0..count {
                    items.push(self.value(depth + 1)?);
                }
                Ok(Value::Array(items))
            }
            MAJOR_MAP => {
                let count = self.count(argument, 2)?;
                let mut entries: Vec<(u64, Value)> = Vec::new();
                for _ in 0..count {
                    let key = match self.head()? {
                        (MAJOR_UINT, key) => key,
                        _ => return Err(CborError::KeyNotUint),
                    };
                    if let Some((previous, _)) = entries.last()
                        && key <= *previous
                    {
                        return Err(CborError::KeysNotAscending);
                    }
                    entries.push((key, self.value(depth + 1)?));
                }
                Ok(Value::Map(entries))
            }
            other => Err(CborError::UnsupportedType(other)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boundaries() -> Vec<(Value, Vec<u8>)> {
        let max32 = u64::from(u32::MAX);
        vec![
            (Value::Uint(0), vec![0x00]),
            (Value::Uint(23), vec![0x17]),
            (Value::Uint(24), vec![0x18, 24]),
            (Value::Uint(255), vec![0x18, 0xff]),
            (Value::Uint(256), vec![0x19, 0x01, 0x00]),
            (Value::Uint(65_535), vec![0x19, 0xff, 0xff]),
            (Value::Uint(65_536), vec![0x1a, 0x00, 0x01, 0x00, 0x00]),
            (Value::Uint(max32), vec![0x1a, 0xff, 0xff, 0xff, 0xff]),
            (Value::Uint(max32 + 1), vec![0x1b, 0, 0, 0, 1, 0, 0, 0, 0]),
            (
                Value::Uint(u64::MAX),
                vec![0x1b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff],
            ),
        ]
    }

    fn containers() -> Vec<(Value, Vec<u8>)> {
        vec![
            (Value::Bytes(vec![]), vec![0x40]),
            (Value::Bytes(vec![1, 2]), vec![0x42, 1, 2]),
            (Value::Array(vec![]), vec![0x80]),
            (
                Value::Map(vec![
                    (0, Value::Uint(1)),
                    (9, Value::Array(vec![Value::Bytes(vec![7])])),
                ]),
                vec![0xa2, 0x00, 0x01, 0x09, 0x81, 0x41, 0x07],
            ),
        ]
    }

    fn encodes(cases: Vec<(Value, Vec<u8>)>) -> bool {
        cases.iter().all(|(value, bytes)| encode(value) == *bytes)
    }

    fn decodes(cases: Vec<(Value, Vec<u8>)>) -> bool {
        cases
            .into_iter()
            .all(|(value, bytes)| decode(&bytes) == Ok(value))
    }

    #[test]
    fn integers_encode_in_the_shortest_head_at_every_boundary() {
        assert!(encodes(boundaries()));
    }

    #[test]
    fn integers_decode_from_the_shortest_head_at_every_boundary() {
        assert!(decodes(boundaries()));
    }

    #[test]
    fn containers_encode_as_expected() {
        assert!(encodes(containers()));
    }

    #[test]
    fn containers_decode_as_expected() {
        assert!(decodes(containers()));
    }

    #[test]
    fn everything_outside_the_profile_is_refused_with_its_reason() {
        let cases: Vec<(&[u8], CborError)> = vec![
            (&[], CborError::Truncated),
            (&[0x18], CborError::Truncated),
            (&[0x18, 23], CborError::NotShortest),
            (&[0x19, 0x00, 0xff], CborError::NotShortest),
            (&[0x1a, 0x00, 0x00, 0xff, 0xff], CborError::NotShortest),
            (
                &[0x1b, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff],
                CborError::NotShortest,
            ),
            (&[0x58, 0x01, 0x00], CborError::NotShortest),
            (&[0x98, 0x00], CborError::NotShortest),
            (&[0xb8, 0x00], CborError::NotShortest),
            (&[0x20], CborError::UnsupportedType(1)),
            (&[0x60], CborError::UnsupportedType(3)),
            (&[0xc0, 0x00], CborError::UnsupportedType(6)),
            (&[0xf4], CborError::UnsupportedType(7)),
            (&[0xf9, 0x00, 0x00], CborError::UnsupportedType(7)),
            (&[0x5f, 0x41, 0x00, 0xff], CborError::IndefiniteLength),
            (&[0x9f, 0xff], CborError::IndefiniteLength),
            (&[0xbf, 0xff], CborError::IndefiniteLength),
            (&[0x1c], CborError::IndefiniteLength),
            (&[0x1d], CborError::IndefiniteLength),
            (&[0x1e], CborError::IndefiniteLength),
            (&[0x5d], CborError::IndefiniteLength),
            (&[0x9e], CborError::IndefiniteLength),
            (&[0xbd], CborError::IndefiniteLength),
            (&[0x42, 0x01], CborError::Truncated),
            (&[0x82, 0x01], CborError::Truncated),
            (&[0x00, 0x00], CborError::TrailingBytes),
            (&[0xa1, 0x40, 0x00], CborError::KeyNotUint),
            (&[0xa2, 0x01, 0x00, 0x00, 0x00], CborError::KeysNotAscending),
            (&[0xa2, 0x01, 0x00, 0x01, 0x00], CborError::KeysNotAscending),
        ];
        let wrong: Vec<_> = cases
            .into_iter()
            .filter(|(bytes, error)| decode(bytes) != Err(*error))
            .collect();
        assert_eq!(wrong, vec![]);
    }

    /// FORMAT.md's limit, written out so that changing `MAX_DEPTH` fails these tests.
    const SIXTEEN: usize = 16;

    fn nested(depth: usize) -> Vec<u8> {
        let mut bytes = vec![0x81; depth];
        bytes.push(0x00);
        bytes
    }

    #[test]
    fn nesting_to_the_limit_decodes() {
        assert!(decode(&nested(SIXTEEN)).is_ok());
    }

    /// Sixteen arrays around one more, empty container, which sits at depth 16 and holds nothing.
    fn nested_around(innermost: u8) -> Vec<u8> {
        let mut bytes = vec![0x81; SIXTEEN];
        bytes.push(innermost);
        bytes
    }

    #[test]
    fn an_empty_array_at_the_limit_decodes() {
        assert!(decode(&nested_around(0x80)).is_ok());
    }

    #[test]
    fn an_empty_map_at_the_limit_decodes() {
        assert!(decode(&nested_around(0xa0)).is_ok());
    }

    #[test]
    fn nesting_past_the_limit_is_refused() {
        assert_eq!(decode(&nested(SIXTEEN + 1)), Err(CborError::TooDeep));
    }
}
