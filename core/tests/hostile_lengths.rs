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

/// A check's name and the check, which holds when it returns true.
type Check = (&'static str, fn() -> bool);

fn main() {
    let checks: [Check; 6] = [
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
