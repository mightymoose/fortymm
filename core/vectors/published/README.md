# Published test vectors

Copied byte for byte from their publishers and never edited, so the tests need no network. In
`tests/signatures.rs`, every expected answer comes from these files, or from a stated change to one
of their cases (FORMAT.md section 5), with three exceptions, each labelled where it is used: the
record ids stated in `../records.json`, and the two generated sets `../off-curve-keys.json` and
`../boundary-signatures.json`, whose scripts check themselves against these files first.

## Wycheproof (`wycheproof/`)

Project Wycheproof, by Google, now kept by C2SP: https://github.com/C2SP/wycheproof. Apache
License 2.0, in `wycheproof/LICENSE`. Taken from commit
`c0cfeee0654850a5f407628a00381e6e685227cd`, path `testvectors_v1/`, on 2026-12-04.

| File | SHA-256 | What it holds |
|---|---|---|
| `ecdsa_secp256r1_sha256_p1363_test.json` | `c60de693930e386c3a5472d08081623ef8504decc54b38ac01ec6b2a2575c986` | 262 ECDSA P-256 SHA-256 verify cases in 112 key groups, signatures in the 64-byte r‖s form: 173 valid, 89 invalid. 241 signatures are 64 bytes; 21 are other lengths. |
| `ecdh_secp256r1_ecpoint_test.json` | `648f16d077caf2400d02331ca51f44744c72c799830c8d0595d0b18b6dd9f886` | 355 P-256 point cases. Only its seven invalid 33-byte compressed points are used: compressed keys that are not on the curve. |
| `LICENSE` | `58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd` | The Apache License 2.0. |

Wycheproof marks a signature valid whenever ECDSA accepts it, so it calls signatures with a high s
valid. The core refuses them (FORMAT.md section 5, "Low S"); the tests take a published valid
signature as one that must verify only when its s is at most (n - 1) / 2.

## NIST (`nist/`)

The NIST Cryptographic Algorithm Validation Program's SHA test vectors for byte-oriented
implementations (`shabytetestvectors.zip`, CAVS 11.0), from
https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Algorithm-Validation-Program/documents/shs/shabytetestvectors.zip
(zip SHA-256 `929ef80b7b3418aca026643f6f248815913b60e01741a44bba9e118067f4c9b8`), on 2026-12-04.
A work of the US government.

| File | What it holds |
|---|---|
| `SHA256ShortMsg.rsp` | 65 messages of 0 to 64 bytes and their SHA-256 digests. A `Len = 0` case lists `Msg = 00` but means the empty message. |
| `SHA256LongMsg.rsp` | 64 messages of 163 to 6,400 bytes and their digests. |

None of these messages decodes as a record body, so they check the record id of bytes that do not
decode.
