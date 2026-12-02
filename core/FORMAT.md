# FortyMM core format

The design (`~/Development/fortymm/DESIGN-primitives.md`) describes the format in prose and assigns none of its numbers, labels or lists. This file records what this implementation chose. Every value here is in `src/layout.rs`, `src/ids.rs` or `src/cbor.rs`, and `vectors/vectors.json` holds the golden vectors every build checks. Nothing is frozen before the first public release (design section 18).

## 1. Ids

Every id is SHA-256 (design section 4). This implementation chose the labels. Each ends in a zero byte, so no label is a prefix of another.

| Id | Preimage |
|---|---|
| Account id of a key | `"fortymm.account.v1\0"` followed by the 33-byte key |
| Own player id of a key | `"fortymm.own-player.v1\0"` followed by the 33-byte key |

**Public keys.** A key is P-256 in compressed SEC1 form, 33 bytes: `0x02` or `0x03`, then the X coordinate. WebCrypto exports a key's public half uncompressed (`0x04`, X, Y: 65 bytes); the core checks that point is on the curve and compresses it. Every build computes ids itself; no build needs a host to hash.

## 2. Generated usernames


**Provisional.** The design fixes the form (an adjective, an animal and a short suffix, such as `agile-meerkat-4b8z`), that it is computed from the player id alone, that the suffix is four characters or more, that its alphabet has no vowels, and that the word lists are part of the format and frozen once released (sections 8.3, "Moderating usernames", and 8.4). The scheme was chosen by this implementation, and the lists below, which replace its first 64-word placeholders, are its proposal for the user to approve. Changing a list (a word, its place or its length) changes every generated name, so the lists must be final before the first release.

- **Form:** `<adjective>-<animal>-<suffix>`, all lower case ASCII, joined by `-`.
- **Scheme:** read the 32-byte player id as one big-endian unsigned number n. The adjective is `ADJECTIVES[n mod 1007]`; then n becomes n div 1007. The animal is `ANIMALS[n mod 452]`; then n becomes n div 452. Each suffix character, in order, is `SUFFIX_ALPHABET[n mod 29]`, then n becomes n div 29. Because the digits are taken in order, a longer suffix always starts with the shorter one, so the server's "shortest free form" (section 8.4, "Confirmation") only ever adds characters to what a device showed.
- **Suffix alphabet:** `0123456789bcdfghjkmnpqrstvwxz`, 29 characters: the digits, then lower-case consonants without `l` (it looks like `1`) and `y`.
- **Suffix length:** 4 to 16 characters. Anything else is refused. 16 is a limit of this implementation; the design needs only "four or more".
- **Lists:** 1,007 adjectives and 452 animals, in `src/layout.rs` (`layout::username`), in alphabetical order, which is their value order. Each word is 3 to 10 lower-case ASCII letters, no word is in both lists, and each list holds a word once; the core's tests refuse a list that breaks any of these. The words were chosen to be inoffensive alone and in any pairing: positive or neutral adjectives, with nothing about bodies, appearance, age, health or belief; animals people recognise, by one common name. 1,007 × 452 × 29⁴ is about 322 billion four-character names (about 9.3 trillion five-character ones).

The id is a SHA-256 output (section 1), so it is already uniform and is not hashed again.

## 3. CBOR profile

The design (section 4, "Algorithms") fixes the profile's types: unsigned integers, byte strings, arrays, and integer-keyed maps in ascending key order, with no floats, no free text and no indefinite lengths. This implementation adds the rules that make the encoding unique (R2):

- Every integer, length and count uses the shortest head (RFC 8949 section 4.2.1, "preferred serialization").
- Map keys are unsigned integers in **strictly** ascending order, so a repeated key is invalid.
- Negative integers, text, tags, floats and simple values (`true`, `false`, `null`) are refused. So are indefinite lengths and the reserved length codes 28 to 30.
- No value sits deeper than 16 (`cbor::MAX_DEPTH`). The outermost value is depth 0, and each item of an array or map is one deeper than the array or map. So seventeen arrays may nest if the innermost is empty, and a value inside it is refused.
- The decoder accepts exactly one value that fills the input. Trailing bytes are refused.
- A declared length or count longer than the bytes that are left is refused as truncated before anything is reserved for it, so a few bytes claiming billions of elements cost nothing. A count that does fit reserves nothing either: an array or map grows as its items are read, so memory follows the bytes read, not the counts claimed. A decode allocates at most 144 bytes per input byte; `tests/hostile_lengths.rs` gives the reasoning and checks it.

Under these rules each value has exactly one encoding. `tests/cbor.rs` checks the decoder against a second reader built on `ciborium`, which applies each rule above on its own.
