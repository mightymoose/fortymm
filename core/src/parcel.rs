//! A parcel's byte form: an ordered list of records with an environment, packed into bytes and
//! unpacked again (design section 6, FORMAT.md section 6).
//!
//! ```text
//! container version (1 byte)
//! CBOR array [
//!   environment,       unsigned integer
//!   table,             array of the byte strings stored once
//!   records,           array of [body, signature]
//! ]
//! checksum (4 bytes, big-endian), over every byte before it
//! ```
//!
//! Every body is written as the CBOR map it is, with each byte string in the table written as a
//! reference to it: a negative integer, which the profile never allows, whose argument is the
//! table index. Unpacking writes each map out again with the references replaced, which gives the
//! body's exact bytes because the profile has one encoding per value.
//!
//! Unpacking reads no record: it does not look at a body's kind or fields and checks no
//! signature, so a parcel made by a newer build with kinds this one does not know still unpacks.

use std::collections::HashMap;
use std::fmt;

use crate::cbor::{self, CborError, Reader, Value};
use crate::layout::parcel as layout;
use crate::layout::record::MAX_BODY_LENGTH;

/// One record as a parcel carries it: its body and its signature, neither of them read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Record {
    /// The body's bytes, as signed.
    pub body: Vec<u8>,
    /// The signature over them.
    pub signature: [u8; layout::SIGNATURE_LENGTH],
}

/// An environment and an ordered list of records.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Parcel {
    /// The environment number (FORMAT.md section 4). Any number packs.
    pub environment: u64,
    /// The records, in order. There may be none.
    pub records: Vec<Record>,
}

/// Why a parcel cannot be packed. Holds the index of the record at fault.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PackError {
    /// The body is longer than the largest body.
    BodyTooLong(usize),
    /// The body is not one value of the CBOR profile.
    NotInProfile(usize, CborError),
    /// The body is a value of the profile, but not a map.
    NotAMap(usize),
    /// The parcel would be longer than the longest parcel.
    TooLong,
    /// The bodies together are longer than the most a parcel's bodies may come to. The caller
    /// splits the records into several parcels.
    BodiesTooLong,
}

impl fmt::Display for PackError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            PackError::BodyTooLong(index) => write!(
                f,
                "record {index}'s body is longer than {MAX_BODY_LENGTH} bytes"
            ),
            PackError::NotInProfile(index, error) => {
                write!(f, "record {index}'s body is not canonical CBOR: {error}")
            }
            PackError::NotAMap(index) => write!(f, "record {index}'s body is not a map"),
            PackError::TooLong => write!(
                f,
                "the parcel would be longer than {} bytes",
                layout::MAX_PARCEL_LENGTH
            ),
            PackError::BodiesTooLong => write!(
                f,
                "the bodies together would be longer than {} bytes",
                layout::MAX_BODIES_LENGTH
            ),
        }
    }
}

impl std::error::Error for PackError {}

/// Bytes that are not a parcel. The parcel is rejected whole (design section 6.1, "Damage is
/// detected").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Damaged;

impl fmt::Display for Damaged {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("damaged parcel")
    }
}

impl std::error::Error for Damaged {}

/// The parcel's bytes.
pub fn pack(parcel: &Parcel) -> Result<Vec<u8>, PackError> {
    let mut out = vec![layout::CONTAINER_VERSION];
    out.extend(container(parcel)?);
    let checksum = checksum(&out);
    out.extend_from_slice(&checksum.to_be_bytes());
    Ok(out)
}

/// The CBOR container: everything between the version byte and the checksum. Refused as soon as
/// the parcel would be longer than the longest parcel.
fn container(parcel: &Parcel) -> Result<Vec<u8>, PackError> {
    let total = parcel
        .records
        .iter()
        .try_fold(0usize, |total, record| total.checked_add(record.body.len()));
    if total.is_none_or(|total| total > layout::MAX_BODIES_LENGTH) {
        return Err(PackError::BodiesTooLong);
    }
    let bodies = parcel
        .records
        .iter()
        .enumerate()
        .map(|(index, record)| {
            if record.body.len() > MAX_BODY_LENGTH {
                return Err(PackError::BodyTooLong(index));
            }
            match cbor::decode(&record.body) {
                Ok(map @ Value::Map(_)) => Ok(map),
                Ok(_) => Err(PackError::NotAMap(index)),
                Err(error) => Err(PackError::NotInProfile(index, error)),
            }
        })
        .collect::<Result<Vec<Value>, PackError>>()?;

    let table = shared_strings(&bodies);
    let index: HashMap<&[u8], u64> = table
        .iter()
        .enumerate()
        .map(|(position, bytes)| (bytes.as_slice(), position as u64))
        .collect();
    let reference = |bytes: &[u8]| index.get(bytes).copied();

    let mut out = Vec::new();
    cbor::write_head(&mut out, cbor::MAJOR_ARRAY, 3);
    cbor::write_head(&mut out, cbor::MAJOR_UINT, parcel.environment);
    cbor::write_head(&mut out, cbor::MAJOR_ARRAY, table.len() as u64);
    for bytes in &table {
        write_bytes(&mut out, bytes);
    }
    cbor::write_head(&mut out, cbor::MAJOR_ARRAY, parcel.records.len() as u64);
    for (record, body) in parcel.records.iter().zip(&bodies) {
        cbor::write_head(&mut out, cbor::MAJOR_ARRAY, 2);
        cbor::encode_with(body, &mut out, &reference);
        write_bytes(&mut out, &record.signature);
        if 1 + out.len() + layout::CHECKSUM_LENGTH > layout::MAX_PARCEL_LENGTH {
            return Err(PackError::TooLong);
        }
    }
    Ok(out)
}

/// The environment and records in a parcel's bytes, or [`Damaged`].
///
/// The checksum, the version byte and the container are each checked on their own. The container
/// must be exactly what [`pack`] writes for what it unpacks to, so each parcel has one byte form:
/// a string stored once that appears only once, one written out where it should be a reference,
/// or anything after the records, is damage.
pub fn unpack(bytes: &[u8]) -> Result<Parcel, Damaged> {
    if bytes.len() > layout::MAX_PARCEL_LENGTH || bytes.len() < 1 + layout::CHECKSUM_LENGTH {
        return Err(Damaged);
    }
    let (covered, stored) = bytes.split_at(bytes.len() - layout::CHECKSUM_LENGTH);
    if checksum(covered).to_be_bytes() != stored {
        return Err(Damaged);
    }
    if covered[0] != layout::CONTAINER_VERSION {
        return Err(Damaged);
    }
    let written = &covered[1..];

    let mut reader = Reader::new(written);
    let (environment, table) = header(&mut reader).map_err(|_| Damaged)?;
    let rest = &written[reader.position()..];
    let mut reader = Reader::new(rest);
    let records = records(&mut reader, &table).map_err(|_| Damaged)?;

    let parcel = Parcel {
        environment,
        records,
    };
    if container(&parcel).as_deref() != Ok(written) {
        return Err(Damaged);
    }
    Ok(parcel)
}

/// The container's head, its environment and its table.
fn header(reader: &mut Reader<'_>) -> Result<(u64, Vec<Vec<u8>>), CborError> {
    if reader.array()? != 3 {
        return Err(CborError::UnsupportedType(cbor::MAJOR_ARRAY));
    }
    let environment = reader.uint()?;
    let count = reader.array()?;
    let mut table = Vec::new();
    for _ in 0..count {
        table.push(reader.bytes()?.to_vec());
    }
    Ok((environment, table))
}

/// The records, each body rebuilt with its references written out. Nothing may follow them.
fn records<'a>(reader: &mut Reader<'a>, table: &'a [Vec<u8>]) -> Result<Vec<Record>, CborError> {
    let count = reader.array()?;
    let mut records = Vec::new();
    // What the bodies may still come to. Each body is read with no more than this as its limit,
    // so reading stops as soon as the total would pass the cap.
    let mut left = layout::MAX_BODIES_LENGTH;
    for _ in 0..count {
        if reader.array()? != 2 {
            return Err(CborError::UnsupportedType(cbor::MAJOR_ARRAY));
        }
        let body = match reader.body(table, MAX_BODY_LENGTH.min(left))? {
            map @ Value::Map(_) => cbor::encode(&map),
            _ => return Err(CborError::UnsupportedType(cbor::MAJOR_BYTES)),
        };
        left = left.checked_sub(body.len()).ok_or(CborError::TooLong)?;
        let signature = reader
            .bytes()?
            .try_into()
            .map_err(|_| CborError::Truncated)?;
        records.push(Record { body, signature });
    }
    reader.finish()?;
    Ok(records)
}

fn write_bytes(out: &mut Vec<u8>, bytes: &[u8]) {
    cbor::write_head(out, cbor::MAJOR_BYTES, bytes.len() as u64);
    out.extend_from_slice(bytes);
}

/// The byte strings stored once: those at least [`layout::SHARED_MIN_LENGTH`] long that appear
/// at least twice across the bodies, in order of first appearance, walking the bodies in order
/// and each body depth first.
fn shared_strings(bodies: &[Value]) -> Vec<Vec<u8>> {
    let mut order: Vec<&[u8]> = Vec::new();
    let mut counts: HashMap<&[u8], usize> = HashMap::new();
    let mut stack: Vec<&Value> = bodies.iter().rev().collect();
    while let Some(value) = stack.pop() {
        match value {
            Value::Uint(_) => {}
            Value::Bytes(bytes) => {
                if bytes.len() >= layout::SHARED_MIN_LENGTH {
                    let count = counts.entry(bytes).or_insert(0);
                    if *count == 0 {
                        order.push(bytes);
                    }
                    *count += 1;
                }
            }
            Value::Array(items) => stack.extend(items.iter().rev()),
            Value::Map(entries) => stack.extend(entries.iter().rev().map(|(_, item)| item)),
        }
    }
    order
        .into_iter()
        .filter(|bytes| counts[bytes] >= 2)
        .map(<[u8]>::to_vec)
        .collect()
}

/// CRC-32C (the Castagnoli polynomial), most significant bit first, initial value all ones,
/// result inverted (FORMAT.md section 6).
pub fn checksum(data: &[u8]) -> u32 {
    let mut register = layout::CHECKSUM_INITIAL;
    for &byte in data {
        register ^= u32::from(byte) << 24;
        for _ in 0..8 {
            register = if register & 0x8000_0000 != 0 {
                (register << 1) ^ layout::CHECKSUM_POLYNOMIAL
            } else {
                register << 1
            };
        }
    }
    !register
}
