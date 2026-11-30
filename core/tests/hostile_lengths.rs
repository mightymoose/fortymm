//! A few bytes can declare an array, a byte string or a map of billions of elements. The decoder
//! must refuse each as truncated without first reserving memory for it, or a tiny hostile parcel
//! could exhaust the server. This file is its own test binary, so the allocations counted are the
//! decoder's and not another test's.

use std::alloc::System;

use fortymm_core::cbor::{self, CborError, Value};
use stats_alloc::{INSTRUMENTED_SYSTEM, Region, StatsAlloc};

#[global_allocator]
static ALLOCATOR: &StatsAlloc<System> = &INSTRUMENTED_SYSTEM;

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
    assert!(refused_as_truncated_with_little_allocated(&[
        0x9a, 0xff, 0xff, 0xff, 0xff, 0x00
    ]));
}

#[test]
fn a_byte_string_claiming_four_gigabytes_is_truncated_and_reserves_nothing() {
    assert!(refused_as_truncated_with_little_allocated(&[
        0x5a, 0xff, 0xff, 0xff, 0xff, 0x00
    ]));
}

#[test]
fn a_map_claiming_four_billion_entries_is_truncated_and_reserves_nothing() {
    assert!(refused_as_truncated_with_little_allocated(&[
        0xba, 0xff, 0xff, 0xff, 0xff, 0x00, 0x00
    ]));
}
