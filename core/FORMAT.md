# FortyMM core format

The design (`~/Development/fortymm/DESIGN-primitives.md`) describes the format in prose and assigns none of its numbers, labels or lists. This file records what this implementation chose. Every value here is in `src/layout.rs`, `src/ids.rs`, `src/cbor.rs`, `src/record.rs` or `src/signature.rs`. `vectors/vectors.json` holds the golden vectors every build checks, and `vectors/records.json` the record bodies and how each decodes. Nothing is frozen before the first public release (design section 18).

## 1. Ids

Every id is SHA-256 (design section 4). This implementation chose the labels. Each ends in a zero byte, so no label is a prefix of another. A record id has no label: the design defines it as the hash of the body.

| Id | Preimage |
|---|---|
| Account id of a key | `"fortymm.account.v1\0"` followed by the 33-byte key |
| Own player id of a key | `"fortymm.own-player.v1\0"` followed by the 33-byte key |
| Record id | The record body's bytes, with no label. The signature is not part of it (design section 4). `record::id` gives it for any bytes, whether or not they decode, because intake looks a record up by its id before decoding it (design section 7, step 2). `record::read` gives the same id for a body that decodes. |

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

## 4. Record body

Ported from the earlier core (`~/Development/fortymm/core/FORMAT.md`, sections 2 to 6 and 9), its decoding half: `src/record.rs` decodes a body (`record::decode`). It also builds the body of a `hello` (`record::hello`, "Building" below), and no other. Signatures are checked (section 5); converting each platform's signature, outcome ids and parcels come later.

A body is one CBOR map in the profile of section 3. Keys 0 to 6 are the header and mean the same in every kind. Key 7 is reserved. Keys from 8 up are the kind's own fields.

| Key | Field | Type | Present |
|---|---|---|---|
| 0 | Format version | uint, currently **1** | always |
| 1 | Kind | uint (below) | always |
| 2 | Environment | uint (below) | always |
| 3 | Signer | bytes(33): compressed SEC1 P-256 point, first byte 0x02 or 0x03 | always |
| 4 | Random value | bytes(8) | always |
| 5 | Clock reading | uint, milliseconds since the Unix epoch | optional, display only |
| 6 | Stamp | bytes(8) | in `grant` and every identity request, and nowhere else |

The design fixes the five header fields and their order (section 4, "Body layout"), the 33-byte signer, the 8-byte random value, the optional clock reading, and the stamp in grants and requests (sections 4 and 8.3). This implementation chose the keys, the stamp's size, the clock's unit, and putting the stamp in the header range so its key is the same in every kind. The format version is one number for the whole layout, so a new layout for one kind needs a new format version.

**Largest body.** 4,096 bytes (`layout::record::MAX_BODY_LENGTH`). The design sets no maximum. A longer body is refused before it is read.

**Kind numbers.**

| Number | Name in code | Design name | Fields decoded |
|---|---|---|---|
| 1 | `hello` | `hello` | yes |
| 2 | `player` | `player` | yes |
| 3 | `match` | `match` | yes |
| 4 | `score` | `score` | yes |
| 5 | `result` | `result` | yes |
| 6 | `ruling` | `ruling` | yes |
| 7 | `close-match` | `close` (section 4) | yes |
| 8 | `grant` | `grant` | yes |
| 16 | `attach-email` | `attach-email` | **no**, for now |
| 17 | `join` | `join` | **no**, for now |
| 18 | `same-person` | `same-person` | yes |
| 19 | `name` | `name` | **no**, for now |
| 20 | `release` | `release` | yes |
| 21 | `revoke` | `revoke` | yes |
| 22 | `change-email` | `change-email` | **no**, for now |
| 23 | `close-account` | `close` (section 8.3) | **no**, for now |
| 24 | `suspend` | `suspend` | yes |
| 25 | `reinstate` | `reinstate` | yes |
| 26 | `clear-name` | `clear-name` | yes |

The design calls both 7 and 23 `close`. They are different kinds with different signers and effects, so they have separate numbers and names. Numbers 9 to 15 are left free for record kinds, and 16 to 31 hold the identity requests.

**Environment numbers.** 1 production, 2 UAT, 3 development (a developer's own stack). An unknown environment number still decodes: refusing a record from the wrong environment is the server's first intake step (design section 7).

**Kind fields.** "id" means bytes(32). Lists are arrays. A field marked optional is omitted when absent, never written as an empty value.

| Kind | Key | Field | Type |
|---|---|---|---|
| `hello`, `player` | | none | |
| `match` | 8 | sides | array of exactly 2 arrays of player ids; one may be empty (an anonymous side), never both |
| | 9 | terms | bytes, opaque |
| `score` | 8 | match | id |
| | 9 | slot | uint: n for game n; any uint is accepted |
| | 10 | value | bytes, opaque |
| | 11 | replaces | array of record ids, possibly empty |
| `result` | 8 | subject | the subject (below) |
| | 9 | player it is given for | id |
| | 10 | supersedes | array of record ids, possibly empty |
| `ruling` | 8 | subject | the subject |
| `close-match` | 8 | match | id |
| | 9 | official result's tag | bytes(8), optional |
| `grant` | 8 | grant subject | map (below) |
| | 9 | side | uint: 1 giving, 2 receiving |
| `same-person` | 8, 9 | the two players | id, id |
| `release` | 8 | player | id |
| `revoke` | 8 | key | bytes(33), compressed point |
| `suspend`, `reinstate` | 8 | account, named by its own player | id |
| | 9 | staff member's own player | id |
| | 10 | reason code | uint |
| `clear-name` | 8 | player | id |
| | 9 | staff member's own player | id |
| | 10 | reason code | uint |

A decoded kind must have exactly these keys, and its stamp exactly when it carries one. Any other key is refused, so a known kind cannot gain a field without a new format version.

**Why a body is refused.** Keys are read in ascending order and the first fault is reported, holding the top-level key it is under (`record::Unreadable`). A required key that is absent is a missing field. A key the kind does not have is an unexpected field. A field of the wrong type, length or value is a bad field, even when the fault is inside it: a grant subject without its player is a bad field 8, not a missing key 0. A stray key below one the decoder wants, such as key 7 before a kind's key 8, is an unexpected field 7. The earlier core reported that case as a missing field 8, even when key 8 was there. That is one of two places where this decoder differs from the earlier core. The other is the stamp on the five requests not decoded (below), which the earlier core did not require.

**Subject** of a `result` or `ruling` (design section 4, "Subject"): the array `[match id, seen list, result content]`. The seen list is an array of 8-byte tags, oldest first. The content is opaque bytes. It is embedded as a CBOR value, so its bytes are a contiguous slice of the body.

**Grant subject** (design section 8.3): a map with key 0 the player, 1 the receiving account, 2 the account that leaves (optional), 3 the receiver's player that this one becomes the same as (optional), and 4 a random value, bytes(8). A record never holds an account id, so keys 1 and 2 name an account by one of its players. A grant whose subject has key 2 is a handover.

**Kinds this build does not interpret.** A body whose kind number is not in the table, whose kind is one of the five not decoded, or whose format version is not 1 still decodes, as long as the whole body is valid in the profile and keys 0 to 4 are present and well typed (keys 5 and 6 well typed if present). Every other entry is kept as it is (`Content::Other`). This is what the design's "Server does not yet understand the kind" relies on (section 10).

**The five requests not decoded, for now.** `attach-email`, `join`, `name`, `change-email` and `close-account` are read like a kind from a newer app, with one exception. Every request carries a stamp (design section 4), so a version-1 body of one of the five without a stamp is a missing field 6. The earlier core accepted it. The design does not settle their fields yet: where `name`'s username goes when a record may hold no text, what `attach-email`, `join` and `change-email` prove now that email proof has moved, `join`'s player choice, and the different fields a `close-account` needs when the server signs it for staff. This is temporary. This build cannot create any of the five.

One consequence was accepted as temporary (2 December). The server's intake holds back the later records of every account a held-back request names (design section 7, intake step 4). For a kind it cannot read, it can hold back only its signer's account. So until `join` and `close-account` are decoded, the account a `join` becomes part of, and the account a staff `close-account` names, are not held back. A `close-account` signed by the account's own key is still covered, because its signer's account is the closed account. The gap closes when their layouts are designed.

**Left to the layers above.** The decoder checks each field on its own. It refuses nothing because of how two fields relate, so these bodies decode, and the cases hold examples of each:
- A `grant` whose subject names both the account that leaves and the player this one becomes the same as. That is valid: it is a handover to the player's own account (design section 8.3, "A player leaving an account"). Whether the receiving account manages that player is checked when the server judges the receiving side.
- A `score` that lists the same id twice in "replaces", or a `result` that does so in "supersedes". Both lists are for display only (design section 4 and D9), so a repeat changes nothing. The body keeps the list as signed.
- A `match` with a player on both sides. The design leaves this open: section 12 lists a match in which both sides resolve to one player. Nothing checks it yet.
- A `same-person` that names one player twice. The design does not say. Its effect, two players becoming one, would do nothing. Nothing checks it yet. Whether to refuse it is left to the server's intake decision.

**Checks.** `tests/records.rs` decodes the cases in `vectors/records.json`, which a generator there writes from plain CBOR values, each with the result it was built to have, reason and key included. Every field of every interpreted kind is there missing, of the wrong type and, where its length is fixed, one byte short and one byte long. So is every value inside a field. Some bodies have two faults, so that the first in key order is the one reported. Some bodies over the limit are not records at all, and some bodies read as `Content::Other` have a faulty header. A second reader built on `ciborium-ll` reads the same fields from every body. Wrong versions of the decoder must each be caught by the cases:
- reading an unknown kind, or format version 2, as an error;
- reading format version 0, or one above 2, as version 1;
- accepting a body that is not canonical, an extra key on a known kind, or a body over the limit;
- letting any kind that carries a stamp go without one, the five requests not decoded included (each kind has at least 20 such cases), or calling a missing or unwanted stamp malformed;
- reporting a malformed or missing field of any kind under another key;
- leaving a wrong length or a wrong type anywhere in a field to the re-encode check;
- reading a body before checking its length, checking the stamp after the kind's fields, or reading a match's terms before checking its sides;
- skipping the clock or stamp check on a body read as `Content::Other`;
- reading a grant side other than 1 or 2 as receiving;
- accepting a match with both sides empty, or calling it missing its sides;
- accepting an extra key in a grant subject, or naming its missing key in place of the subject's;
- giving the earlier core's reason for a stray key 7.

`vectors/earlier-core.json` is the earlier core's vector file, unchanged. Its record bodies must decode to what it states, and each of its twelve faulty bodies must be refused for the reason the earlier core gives. That file states no reasons, so the reasons in the test come from running the earlier core.

**Reading.** `record::read` decodes a body and gives what the server's intake needs about it (design section 7): its record id, its class, its signer, and the account it changes besides its signer's (`record::Reading`). A body that does not decode is refused for the same reason as by `record::decode`.
- **Record id.** The SHA-256 digest of the body, with no label.
- **Class** (`journal::Kind`), at format version 1:

| Kinds | Class |
|---|---|
| `score` | score |
| `player` | player |
| `grant` | grant |
| `same-person`, `release`, `revoke`, `suspend`, `reinstate`, `clear-name` | request |
| `hello`, `match`, `result`, `ruling`, `close-match` | other |
| any kind at another format version, an unknown kind number, and the five requests not decoded | unknown |

- **The account it names.** A record never holds an account id, so it names an account by one of its players or one of its keys (`record::Party`). Which account that is depends on the server's current state, so intake works it out. A `suspend` or `reinstate` names the account at key 8, by its own player, and not the staff member's at key 9. A `revoke` names the account of the key at key 8. A handover names the account that leaves, at key 2 of its subject, and not the receiving account. Nothing else names one, so a `release`, `clear-name` or `same-person` names none, and neither does a grant that is not a handover.

The five requests not decoded are unknown, not requests, on purpose. The server's intake answers "retry later" to every unknown record it does not already hold, and stores nothing, and such a record already makes later requests wait (`requirements/journal/ServerIntake.dfy`). A request can be stored and answered, but the server cannot judge these five yet. For an unknown record only its signer's account waits, which is the join and close-account gap above.

**Checks for reading.** Each case in `vectors/records.json` whose body decodes also states its reading. The generator works it out from the body's plain CBOR values with the table above written out a second time, and takes the SHA-256 itself. Every class, and every kind that names an account, is there at least 20 times. So are handovers signed for each side, handovers whose account that leaves is named by the receiver's player, and `suspend` and `reinstate` records whose staff member is their target or whose reason is 0. Wrong versions of `read` must each be caught by the cases:
- a score, request, grant or player read as other;
- a `hello`, `match`, `result`, `ruling` or `close-match` read as a request;
- any of the five requests not decoded read as anything but unknown;
- dropping the account a `suspend`, `reinstate`, `revoke` or handover names;
- naming the wrong account: the staff member's on a `suspend`, or the receiver's on a handover;
- naming an account on a `clear-name`, `release`, `same-person`, or a grant that is not a handover;
- an id hashed with a label, or over the body without its last byte;
- a signer with its other prefix, or a `revoke`'s key taken as its signer.

**Building.** `record::hello` makes the body of a `hello` from the signer's 33-byte key, the environment number, an 8-byte random value and an optional clock reading. It writes format version 1, kind 1, the environment, the signer and the random value, then the clock if there is one, and nothing else: a `hello` has no stamp and no fields of its own. The body goes through the same writer the decoder checks against, so a body it makes decodes to the values it was given. The core makes no random value and signs nothing (design section 4.4): the caller gives the random value from its platform's random generator, and the device signs the bytes with its own key. The wasm binding takes the environment and the clock each as a whole number from 0 to 2^53 - 1 or a bigint from 0 to 2^64 - 1, and refuses anything else, such as a negative number, a fraction, or a number past 2^53 - 1 that a JS number cannot hold exactly. The Python binding takes each as an int from 0 to 2^64 - 1. Every binding refuses a random value that is not 8 bytes. No other kind is built yet.

- **What is refused.** A signer the decoder would refuse (not 33 bytes, or a first byte other than `0x02` or `0x03`), and also a signer whose X is not on the curve. Here the builder is stricter than the decoder. The decoder checks only the length and the first byte, because whether X is on the curve takes field arithmetic, and the signature check refuses such a key anyway (section 5). A builder that accepted one would hand the device a body no signature could ever make good, so it refuses the key where the mistake is made. Any environment number and any clock reading are accepted, as the decoder accepts them.

**Checks for building.** `tests/hello.rs` builds a body from the stated fields of every `hello` case in `vectors/records.json` and requires that case's bytes. The cases are written by `tests/records.rs` from plain CBOR values, and include, after every earlier case, `hello` bodies with each key parity, each environment number the generator uses (1, 2, 3 and 7), no clock, clock 0, the largest clock (2^64 - 1), an ordinary clock, and a clock on each side of every boundary where its CBOR head grows; then environments from 0 to the largest (2^64 - 1), on each side of those boundaries and of 2^53, each with no clock, clock 0, and clocks past 2^53 that a JS number or an f64 cannot hold exactly; then each boundary value, as the environment and as the clock, in at least 20 bodies. Those bodies come from the core's own CBOR writer, which the builder also uses, so the test also writes every case's fields with `ciborium-ll`'s writer and requires the same bytes. Every built body must decode as a `hello`, read with the same signer, and have the record id of its bytes and the id the case file states. Signers with another first byte or another length, and the keys with no point in `vectors/off-curve-keys.json`, must each be refused. The Python and wasm bindings build the same cases (`api/tests/test_core_hello.py`, `web-client/src/core/hello.test.ts`). Wrong versions of the builder must each be caught by at least 20 distinct cases (`./bin/mise run core:hello-mutants`, `mutants/hello/` and `mutants/hello-cbor/`):
- the signer written before the environment, or the two under each other's keys;
- the environment, the signer or the random value left out;
- the environment cut to 8 or 32 bits;
- the kind written as 2, or the format version as 0 or 2;
- the clock always written (as 0 when there is none), never written, left out when it is 0, or passed through an f64;
- the random value cut to 7 bytes, or a stamp written;
- the signer with its other first byte;
- the first byte, the length or the curve point of the signer not checked;
- a number not in its shortest form: the length 8 of the random value, the length 33 of the signer, or a value of 23, 255, 65,535 or 2^32 - 1 alone.

Writing the signer before the environment trips the encoder's own check that keys ascend, which panics; the test counts a build that panics as differing. A writer whose head is one size too big at a single value (23, 255, 65,535 or 2^32 - 1) is caught by the cases holding that value as their environment or clock, more than 20 of them for each; `tests/cbor.rs` does not catch such a writer.

## 5. Signatures

The design (section 4, "Algorithms") fixes ECDSA over P-256 with SHA-256, stored as 64 raw bytes, and says signatures are normalised to one form (section 4.2). The stored form, range and low-s rules are the earlier core's (`~/Development/fortymm/core/FORMAT.md`, section 8), unchanged; the signed message and key rules are written down here for the first time. `signature::verify` checks a signature; it is in `src/signature.rs`.

- **Stored form:** 64 bytes, r then s, each 32 bytes big-endian. This is the IEEE P1363 form WebCrypto gives.
- **Signed message:** the body bytes exactly. Nothing is added before or after them, and the signature is not part of the record id (section 1).
- **Key:** the 33-byte compressed key of section 1, first byte `0x02` or `0x03`. Any other first byte verifies nothing, `0x05` included: SEC1's "compact" form is the same 33 bytes with `0x05` first, and the library reads it as a key, so the core checks the byte itself. A key whose X is not a point on the curve verifies nothing.
- **Range:** r and s must each be 1 to n - 1, where n is the order of the P-256 group.
- **Low S:** s must be at most (n - 1) / 2. ECDSA accepts both (r, s) and (r, n - s), so without this rule anyone holding a record could make a second valid signature for its body. A stored signature with a high s is refused rather than changed, because stored bytes are never rebuilt (design R6). ECDSA signers are free to give either form, so the conversion of a platform's signature, which comes later, must replace a high s with n - s before a record is assembled.

The checks that need no curve arithmetic (the key's first byte, the range, low s) come before the key is decompressed. The core never signs. No public function takes bytes and returns a signature.

**Checks for signatures.** `tests/signatures.rs` takes its expected answers from published vectors, kept in `vectors/published/` with their sources (its README), or from a stated change to one of their cases.
- Valid published signatures with a low s must verify; those with a high s must be refused, and the same signatures with s replaced by n - s must verify.
- Each valid low-s signature must be refused with its s replaced by n - s, with one bit of its body changed, with one bit of the signature changed, against another group's key, with its key's other first byte (`0x02` and `0x03` swapped: the other point with that X), with `0x05` first, and with first bytes that are not a compressed key's.
- Every published invalid signature of 64 bytes must be refused, those with r or s zero or at least n among them.
- Keys not on the curve: the seven compressed points Wycheproof publishes as invalid, and the generated keys in `vectors/off-curve-keys.json`. Each such key is paired with another key's good signature, so these show only that a key that does not read verifies nothing. That the generated keys really have no point is checked twice: by their script, and by asking `p256` in the tests.
- Wycheproof has one valid signature on each side of the low-s limit, and none over a body longer than 20 bytes. So `vectors/boundary-signatures.json` adds 48 generated signatures over the 24 longest bodies in `vectors/records.json` (227 to 335 bytes): half with s = (n + 1) / 2, half with s = n - 1, each refused, and each low form (s = (n - 1) / 2 or 1) verifying, also refused with one bit changed after the body's first 64 bytes. Its script makes them with its own ECDSA in plain Python, which must first give every 64-byte Wycheproof case its published answer.
- The record id is checked against NIST's SHA-256 vectors, which do not decode as records, and against the id `vectors/records.json` states for every body that decodes; its generator hashed them with `sha2` directly, and `record::read` now takes its id from `record::id`.

`./bin/mise run core:generated-vectors` rewrites both generated sets. Wrong versions of `src/signature.rs` and of `record::id` are in `mutants/signature/` and `mutants/record-id/`, and each must be caught by at least 20 distinct cases (`./bin/mise run core:signature-mutants`).
