//! A few bytes can declare an array, a byte string or a map of billions of elements. The decoder
//! must refuse each as truncated without first reserving memory for it, or a tiny hostile parcel
//! could exhaust the server. A claim that does fit the input must not reserve out of proportion to
//! it either. What the decoder takes grows with the values it has read, not with the counts
//! claimed.
//!
//! The allocation counter sees every thread in the process, and the test harness runs threads of
//! its own. So this file has no harness (`harness = false` in Cargo.toml): `main` runs each check
//! in turn on the only thread there is, and a count holds the decoder's allocations and nothing
//! else.

use std::alloc::System;

use fortymm_core::cbor::{self, CborError, MAX_DEPTH, Value};
use fortymm_core::parcel;
use stats_alloc::{INSTRUMENTED_SYSTEM, Region, StatsAlloc};

#[global_allocator]
static ALLOCATOR: &StatsAlloc<System> = &INSTRUMENTED_SYSTEM;

/// Far below what any of the impossible claims would reserve (4 GiB, or 4 billion elements).
const LITTLE: usize = 1024;

/// The most a decode may allocate per input byte, whatever the input. A list of k items has room
/// for at most max(4, 2k) of them, 32 bytes each in an array and 40 in a map. Charge an array's
/// room to its head and its items' first bytes, at most 64 each, and a map's to its head and its
/// keys, at most 80 each. A byte is the head of at most one list and an item or key of at most
/// one other, so none is charged more than 80 + 64. Byte strings are copied at their own length.
const PER_INPUT_BYTE: usize = 144;

/// A body large enough that the counts below need four-byte heads, as the profile requires.
const LARGE: usize = 1024 * 1024;

fn decode_counting(bytes: &[u8]) -> (Result<Value, CborError>, usize) {
    let region = Region::new(ALLOCATOR);
    let result = cbor::decode(bytes);
    (result, region.change().bytes_allocated)
}

fn refused_as_truncated_with_little_allocated(bytes: &[u8]) -> bool {
    matches!(decode_counting(bytes), (Err(CborError::Truncated), allocated) if allocated < LITTLE)
}

fn within_the_bound(bytes: &[u8], expected: Result<(), CborError>) -> bool {
    let (result, allocated) = decode_counting(bytes);
    result.map(|_| ()) == expected && allocated <= PER_INPUT_BYTE * bytes.len()
}

fn head(bytes: &mut Vec<u8>, initial: u8, count: usize) {
    bytes.push(initial);
    bytes.extend_from_slice(&u32::try_from(count).unwrap().to_be_bytes());
}

/// Arrays nested as deep as their items may sit, each claiming one item for every byte after its
/// head, then zeros. Each claim fits what is left, so only the innermost array can be read, and
/// its parent runs out.
fn nested_arrays_each_claiming_the_rest() -> Vec<u8> {
    let mut bytes = Vec::with_capacity(LARGE);
    for _ in 0..MAX_DEPTH {
        let rest = LARGE - bytes.len() - 5;
        head(&mut bytes, 0x9a, rest);
    }
    bytes.resize(LARGE, 0x00);
    bytes
}

/// Maps nested the same way, each claiming one entry for every two bytes after its head, with key
/// 0 holding the next map. The innermost map's zeros repeat key 0, which is where it is refused.
fn nested_maps_each_claiming_the_rest() -> Vec<u8> {
    let mut bytes = Vec::with_capacity(LARGE);
    for level in 0..MAX_DEPTH {
        let rest = LARGE - bytes.len() - 5;
        head(&mut bytes, 0xba, rest / 2);
        if level + 1 < MAX_DEPTH {
            bytes.push(0x00);
        }
    }
    bytes.resize(LARGE, 0x00);
    bytes
}

/// A valid array of one-item arrays nested to the limit around a zero. A one-item list has room
/// for four, the most room per byte a list can have.
fn single_item_chains() -> Vec<u8> {
    let chain = [vec![0x81; MAX_DEPTH - 1], vec![0x00]].concat();
    let chains = LARGE / chain.len();
    let mut bytes = Vec::with_capacity(5 + chains * chain.len());
    head(&mut bytes, 0x9a, chains);
    for _ in 0..chains {
        bytes.extend_from_slice(&chain);
    }
    bytes
}

fn an_array_claiming_four_billion_items_is_truncated_and_reserves_nothing() -> bool {
    refused_as_truncated_with_little_allocated(&[0x9a, 0xff, 0xff, 0xff, 0xff, 0x00])
}

fn a_byte_string_claiming_four_gigabytes_is_truncated_and_reserves_nothing() -> bool {
    refused_as_truncated_with_little_allocated(&[0x5a, 0xff, 0xff, 0xff, 0xff, 0x00])
}

fn a_map_claiming_four_billion_entries_is_truncated_and_reserves_nothing() -> bool {
    refused_as_truncated_with_little_allocated(&[0xba, 0xff, 0xff, 0xff, 0xff, 0x00, 0x00])
}

fn nested_arrays_claiming_what_fits_stay_within_the_bound() -> bool {
    within_the_bound(
        &nested_arrays_each_claiming_the_rest(),
        Err(CborError::Truncated),
    )
}

fn nested_maps_claiming_what_fits_stay_within_the_bound() -> bool {
    within_the_bound(
        &nested_maps_each_claiming_the_rest(),
        Err(CborError::KeysNotAscending),
    )
}

fn single_item_chains_stay_within_the_bound() -> bool {
    within_the_bound(&single_item_chains(), Ok(()))
}

/// A parcel whose one body is a map holding an array of a million references to one 4,000-byte
/// string. Written out, the body would be 4 gigabytes. Unpacking must stop counting at the largest
/// body and refuse it, having allocated in proportion to the parcel, not to what the references
/// stand for.
fn references_to_one_long_string() -> Vec<u8> {
    const REFERENCES: usize = 1_000_000;
    let mut bytes = vec![0x01, 0x83, 0x02, 0x81, 0x59, 0x0f, 0xa0];
    bytes.extend(std::iter::repeat_n(7u8, 4000));
    bytes.extend([0x81, 0x82, 0xa1, 0x08]);
    head(&mut bytes, 0x9a, REFERENCES);
    bytes.extend(std::iter::repeat_n(0x20u8, REFERENCES));
    bytes.extend([0x58, 0x40]);
    bytes.extend([0u8; 64]);
    let checksum = parcel::checksum(&bytes);
    bytes.extend(checksum.to_be_bytes());
    bytes
}

/// Room for the table's copy of the string and one or two bodies' worth, far below what even a
/// few thousand of the references written out would take.
const A_FEW_BODIES: usize = 64 * 1024;

fn unpack_counting(bytes: &[u8]) -> (Result<parcel::Parcel, parcel::Damaged>, usize) {
    let region = Region::new(ALLOCATOR);
    let result = parcel::unpack(bytes);
    (result, region.change().bytes_allocated)
}

fn references_past_the_largest_body_are_damaged() -> bool {
    unpack_counting(&references_to_one_long_string()).0 == Err(parcel::Damaged)
}

fn references_past_the_largest_body_allocate_a_few_bodies_at_most() -> bool {
    unpack_counting(&references_to_one_long_string()).1 <= A_FEW_BODIES
}

/// A parcel as long as a parcel may be, every record a body `{8: reference 0}` to one 4,090-byte
/// string. Each body is 4,095 bytes written out, within the largest body, but all of them would
/// come to about 61 MB.
fn records_referencing_one_long_string() -> Vec<u8> {
    const RECORDS: usize = 14_900;
    let mut bytes = vec![0x01, 0x83, 0x02, 0x81, 0x59, 0x0f, 0xfa];
    bytes.extend(std::iter::repeat_n(7u8, 4090));
    bytes.extend([0x99, (RECORDS >> 8) as u8, RECORDS as u8]);
    for _ in 0..RECORDS {
        bytes.extend([0x82, 0xa1, 0x08, 0x20, 0x58, 0x40]);
        bytes.extend([0u8; 64]);
    }
    let checksum = parcel::checksum(&bytes);
    bytes.extend(checksum.to_be_bytes());
    assert!(
        bytes.len() <= 1 << 20,
        "the parcel is within the longest parcel"
    );
    bytes
}

/// The bodies up to the cap on their total (1 MiB) and what reading them takes, with room to spare:
/// a few MiB, against the 61 MB the bodies would come to.
const A_FEW_MIB: usize = 4 * 1024 * 1024;

fn bodies_past_the_cap_on_their_total_are_damaged() -> bool {
    unpack_counting(&records_referencing_one_long_string()).0 == Err(parcel::Damaged)
}

fn bodies_past_the_cap_on_their_total_allocate_a_few_mib_at_most() -> bool {
    let (_, allocated) = unpack_counting(&records_referencing_one_long_string());
    println!("  the parcel of 14,900 references allocated {allocated} bytes in all");
    allocated <= A_FEW_MIB
}

/// A check's name and the check, which holds when it returns true.
type Check = (&'static str, fn() -> bool);

fn main() {
    let checks: [Check; 10] = [
        (
            "an_array_claiming_four_billion_items_is_truncated_and_reserves_nothing",
            an_array_claiming_four_billion_items_is_truncated_and_reserves_nothing,
        ),
        (
            "a_byte_string_claiming_four_gigabytes_is_truncated_and_reserves_nothing",
            a_byte_string_claiming_four_gigabytes_is_truncated_and_reserves_nothing,
        ),
        (
            "a_map_claiming_four_billion_entries_is_truncated_and_reserves_nothing",
            a_map_claiming_four_billion_entries_is_truncated_and_reserves_nothing,
        ),
        (
            "nested_arrays_claiming_what_fits_stay_within_the_bound",
            nested_arrays_claiming_what_fits_stay_within_the_bound,
        ),
        (
            "nested_maps_claiming_what_fits_stay_within_the_bound",
            nested_maps_claiming_what_fits_stay_within_the_bound,
        ),
        (
            "single_item_chains_stay_within_the_bound",
            single_item_chains_stay_within_the_bound,
        ),
        (
            "references_past_the_largest_body_are_damaged",
            references_past_the_largest_body_are_damaged,
        ),
        (
            "references_past_the_largest_body_allocate_a_few_bodies_at_most",
            references_past_the_largest_body_allocate_a_few_bodies_at_most,
        ),
        (
            "bodies_past_the_cap_on_their_total_are_damaged",
            bodies_past_the_cap_on_their_total_are_damaged,
        ),
        (
            "bodies_past_the_cap_on_their_total_allocate_a_few_mib_at_most",
            bodies_past_the_cap_on_their_total_allocate_a_few_mib_at_most,
        ),
    ];
    let mut failed = Vec::new();
    for (name, check) in checks {
        let passed = check();
        println!("{name} ... {}", if passed { "ok" } else { "FAILED" });
        if !passed {
            failed.push(name);
        }
    }
    assert_eq!(failed, Vec::<&str>::new());
}
