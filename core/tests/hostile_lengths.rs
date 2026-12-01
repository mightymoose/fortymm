//! A few bytes can declare an array, a byte string or a map of billions of elements. The decoder
//! must refuse each as truncated without first reserving memory for it, or a tiny hostile parcel
//! could exhaust the server. A claim that does fit the input must not reserve out of proportion to
//! it either. What the decoder takes grows with the values it has read, not with the counts
//! claimed. This file is its own test binary, so no other file's tests share the allocation
//! counter.

use std::alloc::System;
use std::sync::{Mutex, MutexGuard};

use fortymm_core::cbor::{self, CborError, MAX_DEPTH, Value};
use stats_alloc::{INSTRUMENTED_SYSTEM, Region, StatsAlloc};

#[global_allocator]
static ALLOCATOR: &StatsAlloc<System> = &INSTRUMENTED_SYSTEM;

/// The counter sees every thread in this binary, so the tests take turns: one test's input,
/// built or decoded, must not land in another's count.
static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn alone() -> MutexGuard<'static, ()> {
    ONE_AT_A_TIME
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Far below what any of these claims would reserve (4 GiB of bytes, or 4 billion elements).
const LITTLE: usize = 1024;

fn decode_counting(bytes: &[u8]) -> (Result<Value, CborError>, usize) {
    let region = Region::new(ALLOCATOR);
    let result = cbor::decode(bytes);
    (result, region.change().bytes_allocated)
}

fn refused_as_truncated_with_little_allocated(bytes: &[u8]) -> bool {
    matches!(decode_counting(bytes), (Err(CborError::Truncated), allocated) if allocated < LITTLE)
}

#[test]
fn an_array_claiming_four_billion_items_is_truncated_and_reserves_nothing() {
    let _alone = alone();
    assert!(refused_as_truncated_with_little_allocated(&[
        0x9a, 0xff, 0xff, 0xff, 0xff, 0x00
    ]));
}

#[test]
fn a_byte_string_claiming_four_gigabytes_is_truncated_and_reserves_nothing() {
    let _alone = alone();
    assert!(refused_as_truncated_with_little_allocated(&[
        0x5a, 0xff, 0xff, 0xff, 0xff, 0x00
    ]));
}

#[test]
fn a_map_claiming_four_billion_entries_is_truncated_and_reserves_nothing() {
    let _alone = alone();
    assert!(refused_as_truncated_with_little_allocated(&[
        0xba, 0xff, 0xff, 0xff, 0xff, 0x00, 0x00
    ]));
}

/// Arrays nested as deep as their items may sit, each claiming one item for every byte after its
/// head, then zeros. Each claim fits what is left, so only the innermost array can be read, and
/// its parent runs out.
fn nested_arrays_each_claiming_the_rest(length: usize) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(length);
    for level in 0..MAX_DEPTH {
        let rest = u32::try_from(length - 5 * (level + 1)).unwrap();
        bytes.push(0x9a);
        bytes.extend_from_slice(&rest.to_be_bytes());
    }
    bytes.resize(length, 0x00);
    bytes
}

/// Each one-byte value read is held as a 32-byte value, and a list grown by doubling has at most
/// twice the room it uses. So 64 bytes per input byte, whatever the claims. Reserving by the
/// claimed counts took 512 here, one list per level; reading took 32.
const PER_INPUT_BYTE: usize = 64;

#[test]
fn nested_claims_that_fit_reserve_in_proportion_to_the_input() {
    let _alone = alone();
    let bytes = nested_arrays_each_claiming_the_rest(1024 * 1024);
    assert!(matches!(
        decode_counting(&bytes),
        (Err(CborError::Truncated), allocated) if allocated <= PER_INPUT_BYTE * bytes.len()
    ));
}
