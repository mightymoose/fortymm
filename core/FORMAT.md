# FortyMM core format

The design (`~/Development/fortymm/DESIGN-primitives.md`) describes the format in prose and assigns none of its numbers, labels or lists. This file records what this implementation chose. Every value here is in `src/layout.rs`, `src/ids.rs`, `src/cbor.rs`, `src/record.rs`, `src/signature.rs`, `src/parcel.rs`, `src/terms.rs` or `src/score_value.rs`. `vectors/vectors.json` holds the golden vectors every build checks, and `vectors/records.json` the record bodies and how each decodes. Nothing is frozen before the first public release (design section 18).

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

Ported from the earlier core (`~/Development/fortymm/core/FORMAT.md`, sections 2 to 6 and 9), its decoding half: `src/record.rs` decodes a body (`record::decode`). It also builds the body of a `hello` (`record::hello`, "Building" below) and of a `match` (`record::match_`, "Building a match" below), and no other. Signatures are checked, and WebCrypto's converted to the stored form (section 5); parcels are packed and unpacked (section 6); converting the other platforms' signatures, and outcome ids, come later.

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
| | 9 | terms | bytes, opaque here; their layout is section 7 |
| `score` | 8 | match | id |
| | 9 | slot | uint: n for game n; any uint is accepted |
| | 10 | value | bytes, opaque here; their layout is section 8 |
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

**Building.** `record::hello` makes the body of a `hello` from the signer's 33-byte key, the environment number, an 8-byte random value and an optional clock reading. It writes format version 1, kind 1, the environment, the signer and the random value, then the clock if there is one, and nothing else: a `hello` has no stamp and no fields of its own. The body goes through the same writer the decoder checks against, so a body it makes decodes to the values it was given. The core makes no random value and signs nothing (design section 4.4): the caller gives the random value from its platform's random generator, and the device signs the bytes with its own key. The wasm binding takes the environment and the clock each as a whole number from 0 to 2^53 - 1 or a bigint from 0 to 2^64 - 1, and refuses anything else, such as a negative number, a fraction, or a number past 2^53 - 1 that a JS number cannot hold exactly. The Python binding takes each as an int from 0 to 2^64 - 1. Every binding refuses a random value that is not 8 bytes. A `match` is built too ("Building a match" below); no other kind is.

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

**Building a match.** `record::match_` makes the body of a `match` from the signer's key, the environment number, an 8-byte random value, an optional clock reading, the two sides as lists of player ids, and the terms (`terms::Terms`, section 7). It writes the header as `record::hello` does but with kind 3, then the sides (key 8), each in the order given, then the terms as `terms::write` writes them (key 9). It takes terms, not bytes, so an app cannot make a match whose terms are damaged or of another version. The record id of the body is the match id; the device learns it when it commits the record, as for any record. It refuses:
- a signer `record::hello` refuses;
- two empty sides, which the decoder refuses too;
- rated terms with an empty side. A match can be rated only if both sides have a player, and an app never creates a rated match with an empty side (design section 4, "Rated needs two sides"). The decoder still reads such a match, since one may come from elsewhere;
- a body longer than 4,096 bytes, which the decoder refuses. That is about 118 players in all. The signer, random value and terms are of fixed lengths, so not every length can be made: the longest match body that fits is 4,094 bytes and the shortest refused is 4,097.

It accepts a player named twice, on one side or on both, as the decoder does ("Left to the layers above"). The wasm binding (`match_body`) takes the environment and clock as `hello_body` does, the sides as an array of two arrays of 32-byte player ids, best of as 1, 3, 5 or 7, and rated as a boolean, and refuses anything else. There is no Python binding yet.

**Checks for building a match.** `tests/match_body.rs` builds every case in `vectors/match-bodies.json`, which a generator there writes. Each case states what a match is built from. One that builds also states its bytes, written with `ciborium-ll`'s writer, which shares no code with the core, and its record id, hashed there with `sha2`; one that is refused states why. Every built body must have the case's bytes and id, decode to the sides it was given, and have terms that read as the terms it was given. Every refused case must be refused for its reason. The cases have, at least 20 each: no player on the first side, and on the second; rated, and unrated with both sides; a side of two or more; a player on both sides, and twice on one side; the longest body that fits and the shortest refused; rated terms refused with no player on the first side, and on the second; no clock; an environment or clock past 2^53; and each reason for refusing. Every terms of version 1 builds. The wasm binding builds and refuses the same cases (`web-client/src/core/match.test.ts`). Wrong versions of the builder must each be caught by at least 20 distinct cases (`./bin/mise run core:match-mutants`, `mutants/match/`):
- two empty sides built, or any empty side refused;
- rated terms with an empty side built, or refused only for an empty first side, or only for an empty second side;
- an empty side refused whether or not rated, or rated terms refused whatever the sides;
- a player on both sides refused, or a player named twice on one side written once;
- the length not checked, or checked against a limit 32 bytes shorter or longer;
- the sides swapped, sorted, or written as one list;
- the kind written as 1;
- the terms written always unrated, always best of 5, or under the sides' key.

Refusing a body of exactly 4,096 bytes would be a wrong builder no case can catch, since no match body has that length.

**Checking a record.** `check::check` turns one record's body bytes and its 64-byte signature into what the server's intake takes (design section 7, intake steps 1 and 3): the record id, and its check, passed, failed decoding or failed its signature check (`intake::Check`). It is given the environment the server or device runs in, and the account of each player the caller knows. A device runs the same check on every record it takes in (design section 5.3, `intake`), so the wasm binding has it as well as the Python one. The steps run in the design's order, and a record that fails one is not taken to the next:
- **Record id.** The SHA-256 digest of the bytes, whether or not they decode (section 1).
- **Decoding** (step 1). A body `record::decode` refuses fails decoding.
- **Environment** (step 1). A body made for another environment fails decoding too, with its signer. Its signature is not checked. The design names the environment first, so it is checked as soon as strict decoding reaches the signer: a body for another environment that also fails later is reported as made for its environment.
- **Signature** (step 3). A body whose signature is not a good one by its signer fails its signature check (section 5). That includes a signer with no point on the curve, and a signature with a high s.
- **Passed.** Otherwise the record passes, with its class (as `record::read` gives it), its signer, and the accounts it names.

What else it gives:
- **The signer.** The key in the header, and its account. For now each key is its own account, the account id computed from the key. No identity state exists yet; when it does, the server will give the account the key belongs to now.
- **The accounts it names.** A `revoke` names the account of the key at its key 8. A `suspend` or `reinstate` names the account of the player at its key 8, and a handover the account of its player that leaves, and which account a player belongs to takes the server's state. So the caller gives a map from player ids to accounts, and the check names the account the map gives. A player the map does not hold is left out of the names and listed as unresolved, so that the server can log it. **Leaving one out means its account is not held back**: a later record in the parcel signed by a key of that account is judged as if this record named nothing. Every other kind names no account.
- **Why it failed**, for the server's log (design section 7, intake step 1): the decoder's reason, the record's environment, or a bad signature. A kind this build does not know, with a good signature, passes and has no reason, yet intake answers it "retry later" and the design has the server log it too: the server logs a passed check whose class is unknown as a kind it does not know.
- **The kind number** (key 1), whenever the body decodes strictly, whatever its environment or signature; none when it does not decode. The server stores it with the record (the `kind` column), so the api never reads a body's bytes itself. The wasm binding gives it as a bigint, since a kind number this build does not know may be any number up to 2^64 - 1.

Two choices are this build's, where the design is silent:
- **Where a signer could be read.** The design says only that a failed record's signer is logged, and holds back its account's later records, "where they could be read". In this build a signer is read when strict decoding gets past key 3: the body is within the length limit, is a value of the CBOR profile and a map, and its keys 0, 1, 2 and 3 decode, the signer being 33 bytes starting `0x02` or `0x03` (whether X is on the curve is not checked). A body whose first fault comes after that, at the random value, the clock, the stamp, a kind's field, or an extra key, or that was made for another environment, fails decoding with its signer. A body that fails before it, including any body over the length limit or not in the CBOR profile, fails decoding with no signer (`record::signer`). Such a signer is not proven: no signature is checked. On the server it can only hold back records in the parcel that carries it, which its sender could leave out anyway; on a device the record is simply not taken in.
- **An unknown kind's signature is checked.** The design answers a kind the server does not know "retry later" at step 1, and does not say whether step 3 runs. In this build it does: an unknown kind with a good signature passes, as unknown and naming nothing; with a bad one it fails its signature check. Intake holds both back in the same way: it makes later requests and grant signatures wait, and its signer's account (`requirements/journal/ServerIntake.dfy`).

What the server must add before it calls the check: it looks up the record id first, and does not check a record the ledger already holds (design section 7, intake step 2: no signature is checked); it builds the map of players from its identity state and from the keys that sign records in the parcel; it writes the log, including for a passed check of unknown class; and it refuses a parcel for another environment as a whole (design section 6).

**Checks for checking a record.** `tests/record_check.rs` checks the cases in `vectors/signed-records.json`, which `vectors/signed-records.py` writes from `vectors/records.json` with a plain-Python ECDSA signer (the one in `boundary-signatures.py`, which shares nothing with the core and checks itself against Wycheproof first). For every body in records.json that decodes, the script writes a key of its own over the body's signer, 33 bytes for 33, so the body decodes as before, and signs it. It writes seven cases: a good signature, checked in the body's own environment and in four others (one above, one below, and two that differ only in bit 32 or bit 63, so that a check reading fewer than 64 bits is caught); and one bad signature in turn (by another key, by the same key over a different body, with a high s, or with a signer off the curve), checked in its own environment and one above. Every tenth such body also gets a case whose signer starts with a byte no compressed key has (0x00, 0x01, 0x04 or 0x05 in turn). Every body that does not decode gets one case, with its signer replaced and signed where it has one. Further good records are signed with the key of an unknown kind or of a body that fails after its signer, for the parcels below. And 30 keys of the script's own each sign three records of kinds a server stores (`one_key`), all in one environment, for the api's tests of a key's storage budget (`api/tests/parcel_scenarios.py`). Two lists of pairs serve the same tests: `unknown_then_later`, a good unknown kind and a record of a kind a server stores signed later by the same key in the same environment; and `naming_own_player`, a good request or grant signature whose named player is written over by the own player id (section 1) of the key that signs the pair's other record. Each case states only how it was made. The test works out the expected check a second time, from those facts and records.json: the id and accounts are SHA-256 computed in the test, and the environment and signer of a body that fails after key 3 are read with `ciborium-ll`. Every one of these groups has at least 20 cases: passes; fails decoding with its signer read; fails decoding with its signer not read; a bad signature by another key; a signature good for a different body; a high s; a signer off the curve; another environment, with a good signature and with a bad one, below the record's, and differing only in high bits; a failure after the signer in another environment; a signer with a first byte no compressed key has; an unknown kind, with a good signature and with a bad one; a body over the size limit; and a first fault at each of keys 0, 1, 2 and 3, and after key 3. Each record naming a player is checked with every player known and with none. Every case must give the kind number records.json states for its source when the body decodes, and none when it does not. The Python and wasm bindings check the same cases, the full text of each reason included (`api/tests/test_core_record_check.py`, `web-client/src/core/record-check.test.ts`). The Python test also sends parcels of these records through the check and then `intake`, and requires the outcomes of a plain Python intake written from `ServerIntake.dfy`: small mixed parcels; a held-back request or grant signature naming a player, then a record signed by the key whose account the map gives that player; a body that fails after its signer, then a record signed by that signer; and an unknown kind with a good signature and the same with a bad one, each then followed by records its own key signed, which must get the same outcomes. Wrong versions of the check must each be caught by at least 20 distinct cases (`./bin/mise run core:record-check-mutants`, `mutants/record-check/` and `mutants/record-check-signer/`):
- the signature not checked, or not checked for an unknown kind;
- the signature checked before decoding, or before the environment;
- a bad signature reported as a decoding failure;
- the signer dropped from a decoding failure, or from a record for another environment;
- a signer invented for a body whose signer cannot be read; a signer read past an earlier header fault, from the fourth entry of any body that fails before it (one over the length limit, say), whatever the first byte of key 3, or only when the whole body decodes;
- the environment not checked, checked only for known kinds, compared on its low 32 bits only, or a higher one accepted; the reason naming the server's environment; a body that fails after its signer never reported as for another environment;
- the id taken from the decoded form, or hashed over the body and the signature;
- the names left empty; a revoke naming its signer's account; a named player's account taken from its id rather than the map; a player missing from the map named anyway, or not reported;
- the kind number left out of a record that passes, taken from the format version, or left out of one whose signature is bad;
- a grant reported as another kind, or a request as unknown;
- a high s accepted;
- the signer's account taken as its own player id.

## 5. Signatures

The design (section 4, "Algorithms") fixes ECDSA over P-256 with SHA-256, stored as 64 raw bytes, and says signatures are normalised to one form (section 4.2). The stored form, range and low-s rules are the earlier core's (`~/Development/fortymm/core/FORMAT.md`, section 8), unchanged; the signed message and key rules are written down here for the first time. `signature::verify` checks a signature; it is in `src/signature.rs`.

- **Stored form:** 64 bytes, r then s, each 32 bytes big-endian. This is the IEEE P1363 form WebCrypto gives.
- **Signed message:** the body bytes exactly. Nothing is added before or after them, and the signature is not part of the record id (section 1).
- **Key:** the 33-byte compressed key of section 1, first byte `0x02` or `0x03`. Any other first byte verifies nothing, `0x05` included: SEC1's "compact" form is the same 33 bytes with `0x05` first, and the library reads it as a key, so the core checks the byte itself. A key whose X is not a point on the curve verifies nothing.
- **Range:** r and s must each be 1 to n - 1, where n is the order of the P-256 group.
- **Low S:** s must be at most (n - 1) / 2. ECDSA accepts both (r, s) and (r, n - s), so without this rule anyone holding a record could make a second valid signature for its body. A stored signature with a high s is refused rather than changed, because stored bytes are never rebuilt (design R6). ECDSA signers are free to give either form, so the conversion of a platform's signature replaces a high s with n - s before a record is assembled (Converting, below).

The checks that need no curve arithmetic (the key's first byte, the range, low s) come before the key is decompressed. The core never signs: no function holds a private key or makes a signature from one. The only function that returns a signature, `stored`, rewrites one it is given.

**Converting.** `signature::stored` takes a signature as a platform gives it and returns the stored form. So far it takes only WebCrypto's 64-byte r‖s form (IEEE P1363); DER, which the iOS and Android key stores give, comes with those platforms. It refuses any other length and an r or s of 0 or of n or more, and replaces a high s with n - s, keeping r. It checks no key or body: the caller verifies the whole record afterwards (design 4.5, "Self-check under fault"). It signs nothing: it only rewrites a signature it is given. The wasm binding is `stored_signature`; there is no Python binding, because no Python code signs.

**Checks for converting.** `tests/signatures.rs` takes every expected stored form from the published Wycheproof file and the n - s arithmetic written in the test: each published low-s signature is stored unchanged, each published high-s one and each good one made high is stored with n - s, every published valid signature verifies once stored, no published invalid one does, and an r or s of 0 or of n or more, and every length but 64, is refused. The web client checks the same against OpenSSL (`web-client/src/journal/commit.test.ts`). Wrong versions of the conversion must each be caught by at least 20 cases (`./bin/mise run core:signature-mutants`, `mutants/stored-signature/`).

**Checks for signatures.** `tests/signatures.rs` takes its expected answers from published vectors, kept in `vectors/published/` with their sources (its README), or from a stated change to one of their cases.
- Valid published signatures with a low s must verify; those with a high s must be refused, and the same signatures with s replaced by n - s must verify.
- Each valid low-s signature must be refused with its s replaced by n - s, with one bit of its body changed, with one bit of the signature changed, against another group's key, with its key's other first byte (`0x02` and `0x03` swapped: the other point with that X), with `0x05` first, and with first bytes that are not a compressed key's.
- Every published invalid signature of 64 bytes must be refused, those with r or s zero or at least n among them.
- Keys not on the curve: the seven compressed points Wycheproof publishes as invalid, and the generated keys in `vectors/off-curve-keys.json`. Each such key is paired with another key's good signature, so these show only that a key that does not read verifies nothing. That the generated keys really have no point is checked twice: by their script, and by asking `p256` in the tests.
- Wycheproof has one valid signature on each side of the low-s limit, and none over a body longer than 20 bytes. So `vectors/boundary-signatures.json` adds 48 generated signatures over the 24 longest bodies in `vectors/records.json` (227 to 335 bytes): half with s = (n + 1) / 2, half with s = n - 1, each refused, and each low form (s = (n - 1) / 2 or 1) verifying, also refused with one bit changed after the body's first 64 bytes. Its script makes them with its own ECDSA in plain Python, which must first give every 64-byte Wycheproof case its published answer.
- The record id is checked against NIST's SHA-256 vectors, which do not decode as records, and against the id `vectors/records.json` states for every body that decodes; its generator hashed them with `sha2` directly, and `record::read` now takes its id from `record::id`.

`./bin/mise run core:generated-vectors` rewrites both generated sets. Wrong versions of `src/signature.rs` and of `record::id` are in `mutants/signature/` and `mutants/record-id/`, and each must be caught by at least 20 distinct cases (`./bin/mise run core:signature-mutants`).

## 6. Parcel byte form

Ported from the earlier core (`~/Development/fortymm/core/FORMAT.md`, sections 9 to 11), the byte form and checksum only: the text form, the link and splitting come later. `parcel::pack` packs an environment and an ordered list of records, each a body and its 64-byte signature, into a parcel's bytes. `parcel::unpack` gives them back, or `Damaged`. Both are in `src/parcel.rs` and the numbers in `layout::parcel`.

```
byte 0          container version, currently 1
CBOR array(3)
  uint          environment
  array         table: the byte strings stored once
  array         records, each array(2): [body map, signature bytes(64)]
4 bytes         checksum over every byte before it, big-endian
```

The design fixes the container version, the environment, the records in order, storing repeated byte strings once, and a checksum over all of it (section 6, "Binary form"). The earlier core chose the rest, and this build keeps it, with the changes below.

- **Stored once.** A byte string goes into the table if it is at least 8 bytes long and appears at least twice across the parcel's bodies. Signatures are not considered. The table lists the strings in order of first appearance, walking the bodies in order and each body depth first, map values in key order. Inside a body, every occurrence of a table string is written as a *reference*: CBOR major type 1, a negative integer, with the table index as its argument. The profile refuses negative integers everywhere else (section 3), at any depth and as a map key, so a reference cannot be mistaken for a value.
- **One form: every body is a map.** Each body travels as the CBOR map it is, so references can reach inside it. Unpacking writes each map out again with every reference replaced; because the profile has one encoding per value, those are the signed bytes exactly. `pack` refuses a body that is not one value of the profile, is a value but not a map, or is longer than the largest body (4,096 bytes, section 4). So a body with a negative integer, text, a float, a tag, an indefinite length, a number not in its shortest form or map keys out of order cannot travel in a parcel. Any well-formed map can, whether or not this build understands it as a record.
- **Unpacking reads no record.** It checks the length, the checksum and the version byte, splits the container, rebuilds each body, and checks that the container is exactly what `pack` writes for the result. It never looks at a body's kind or fields, and checks no signature. So a parcel from a newer build, with kinds or format versions this build does not know, unpacks.
- **One byte form.** The container must be exactly what `pack` writes, so a table entry used once or not at all, a table out of order, a string written out where it should be a reference, a signature of another length, or anything after the records, is damage. The checksum and the version byte are checked on their own, before the container.
- **Reading is bounded.** A body is measured as it is read, each reference counted as the byte string it stands for, and it is refused as soon as it would pass the largest body. So a few bytes of references cannot make unpacking build a body longer than that: `tests/hostile_lengths.rs` unpacks a parcel holding a million references to one 4,000-byte string and checks that it allocates under 64 KiB. The bodies together are capped too (below): unpacking keeps a running total and reads each body with what is left of the cap as its limit, so it answers `Damaged` as soon as the total would pass 1 MiB, before building more. Without that, a 1 MiB parcel whose every record references one long string would come to about 61 MB of bodies. `tests/hostile_lengths.rs` unpacks such a parcel, 14,900 records each referencing one 4,090-byte string, and checks that it is damaged and allocates at most 4 MiB in all; it allocates about 2.2 MB, against about 190 MB with no cap. Unpacking holds the bodies and, while it checks the container against what `pack` writes, a second copy of each, so a parcel that does unpack takes about 2 MiB of bodies at its peak, and a binding copying the result out adds 1 MiB more.

**Changed from the earlier core.**
- A parcel may hold no records. The earlier core refused an empty parcel.
- A record's environment is not compared with the parcel's. That meant decoding each body, and the server's first intake step refuses a record from the wrong environment anyway (design section 7).
- The cap on the parcel's length and the cap on its bodies' total are new (below).

**This build's choices, not the design's.** The design sets none of these.
- **One form.** Every body travels as a map with references; there is no second form for bodies that are not maps of the profile.
- **The longest parcel: 1 MiB** (1,048,576 bytes, checksum included, `layout::parcel::MAX_PARCEL_LENGTH`). `pack` refuses a longer parcel, and longer bytes are damage. That is about 3,800 records of 200 bytes; a larger backlog is split into several parcels (design section 6, "Order and splitting"). There is no separate limit on the number of records: the length bounds it, and unpacking allocates as it reads, not as counts claim.
- **The most the bodies may come to: 1 MiB** (1,048,576 bytes, the sum of the unpacked bodies' lengths, `layout::parcel::MAX_BODIES_LENGTH`), the same number as the longest parcel. Stored-once strings make bodies longer than the parcel that carries them, so without this cap a parcel could unpack to many times its size. `pack` refuses records whose bodies come to more (`PackError::BodiesTooLong`), so the caller splits them into several parcels, and `unpack` answers `Damaged`.

**A limit this brings.** An older build cannot unpack a parcel whose bodies use CBOR its profile does not know, because it cannot find the references inside them. A carrier forwards a parcel's text without unpacking it (design P5), so this affects only a device taking such a parcel in.

### Checksum

**CRC-32C** (the Castagnoli polynomial 0x1EDC6F41) computed most significant bit first, with initial register 0xFFFFFFFF and the result inverted, stored as 4 bytes, big-endian. The check value for the ASCII bytes `123456789` is `05440f15`; the usual reflected CRC-32C gives `e3069283`. The earlier core chose it, and this build keeps it. Its bit order suits the text form, which writes bits most significant first, five to a character: with an MSB-first CRC, damage inside a run of characters is a burst in the CRC's sense. The earlier core's section 11 states which damage to text is always detected; that applies once the text form is ported.

For the bytes: every CRC of degree 32 detects every burst of 32 bits or fewer, so any change confined to four consecutive bytes, at the same length, is always detected. Any other damage that leaves bytes of the right shape passes the checksum with a probability of about 2⁻³², and must then also pass the container's checks.

### Checks for parcels

`vectors/parcels.py` writes `vectors/parcels.json` with an implementation of its own: its own reader for the profile, its own writer, and the checksum as the remainder of a polynomial division on Python integers. Before writing anything it must give the earlier core's four checksums, pack the earlier core's five parcels to their exact bytes, unpack each case it writes to what it was made from, and find each damaged byte string damaged. `./bin/mise run core:generated-vectors` rewrites it.

`tests/parcels.rs` checks the core against it and against the earlier core's vectors directly:
- The earlier core's parcels unpack to its records, its records pack to its bytes, and the checksum gives its values.
- Every good case packs to the plain implementation's bytes, those bytes unpack to its environment and records in order, and it round-trips through `pack` and `unpack`. The groups, each of at least 20 cases: empty parcels; one record; many records, some sharing strings and some with a record twice; bodies of exactly 4,096 bytes, some holding a reference; well-formed maps that are not records this build understands (unknown kinds and format versions, missing, extra and mistyped fields); and each environment, 1, 2 and 3, and unknown numbers up to 2⁶⁴ - 1.
- `pack` refuses every body in the refused groups, each of at least 20 cases: not CBOR; CBOR but not a map; numbers or lengths not in their shortest form; map keys out of order or repeated; indefinite lengths; text, tags, floats and simple values; a negative integer, as a value at every depth from 1 to 16 (the deepest the profile allows) and as a map key at depths 1 to 15, each in a body that the profile accepts once the negative integer is made unsigned; and bodies over 4,096 bytes.
- 296 byte strings with a good checksum that are still not a parcel (most of the list above, plus wrong container versions, wrong counts, references past the table, trailing bytes and bodies rebuilt past the largest body) unpack to `Damaged`.
- How a body is measured while it is read is checked in `src/cbor.rs`, at the boundary: 24 bodies whose references rebuild to exactly the limit are read, and the same bodies with a limit one byte lower are refused. Through `unpack` alone it could not be seen, because the comparison with what `pack` writes refuses a long body anyway.
- A parcel of exactly 1 MiB packs and round-trips; one byte longer is refused.
- Records whose bodies come to exactly 1 MiB pack to bytes the test writes by hand and unpack again; one byte more is refused by `pack`, and the same bytes written by hand are `Damaged`. There are 24 cases each, from 256 bodies of 4,096 bytes to 8,738 of 120, each body but a few referencing one string stored once.
- **Damage.** For 24 different parcels from six groups, the smallest with a table first, every single-byte substitution, deletion and insertion, and every truncation, unpacks to the original parcel or to `Damaged`, never to a different one. The test prints how many changed parcels it tried, and reports each parcel with a change that unpacks to a different one as one case. Almost every change is caught by the checksum; the container checks behind it are reached by the damaged byte strings above.

Wrong versions of `src/parcel.rs` and of `src/cbor.rs` are in `mutants/parcel/` and `mutants/parcel-cbor/`, and each must be caught by at least 20 distinct cases (`./bin/mise run core:parcel-mutants`, in the same build as `core:test`), counted over `tests/parcels.rs` and the unit tests of how a body is measured. A wrong version may make several replacements when it has to undo two checks that guard the same thing. The api's `tests/test_core_parcels.py` and the web client's `src/core/parcel.test.ts` run the same cases through the Python and wasm bindings, each with a guard on the number of cases.

## 7. Match terms

**Permanent.** The user confirmed this layout on 10 December 2026, before the first real match was signed with it. A released layout stays readable for ever, so it is never changed: a new setting means a new version (design section 4, "Adding a setting later"). `src/terms.rs` writes and reads it (`terms::write`, `terms::read`), with its numbers in `layout::terms`.

The design puts the settings both sides agree to play under in a `match` record's terms, and leaves their layout to the product, with its own version number (section 4, "Match terms"). The record carries the terms as bytes (section 4, `match` key 9), and decoding a record never reads them: any bytes are a valid terms field.

The terms are one CBOR map in the profile of section 3. Key 0 is the layout's own version, as key 0 of a body is the format version; a new terms version changes nothing else.

**Version 1.**

| Key | Field | Type |
|---|---|---|
| 0 | Layout version | uint, **1** |
| 1 | Best of | uint: 1, 3, 5 or 7, the most games the match can take |
| 2 | Rated | uint: 0 not rated, 1 rated |

Every key is always there, so the terms have one byte form. Rated is a number because the profile has no `true` or `false`. Best of 5, rated, is the 7 bytes `a3 00 01 01 05 02 01`; not rated, they end `02 00`. Two `match` records that differ only in their terms are two matches.

Version 1 also means games to 11, won by 2 clear points. No field says so: a match with other rules needs a new version. So does any other length of match. These keys and numbers are the earlier core's (`~/Development/fortymm/core/FORMAT.md`, section 15), so its terms for best of 1, 3, 5 and 7 are these bytes; the earlier core accepted any odd best of.

**Reading** gives the terms, or one of two reasons there are none:
- **Another version.** The bytes are a map of the profile and key 0, its first entry, is a number other than 1. The version is read before anything else, so this holds whatever the rest of the map holds. An app that cannot read a match's terms cannot show them, and so must not sign a result for that match until it is updated (design section 4, "Adding a setting later").
- **Damaged.** Anything else: bytes outside the profile (a `true` for rated, text, a negative number, a number not in its shortest form, an indefinite length), something other than a map, a map without a version or whose version is not a number, or version 1 terms that are not exactly what writing makes (a key missing or extra, a best of other than 1, 3, 5 or 7, a rated other than 0 or 1, trailing bytes).

Whatever reads, writes back to the same bytes. Writing cannot fail: the terms it takes hold only values the layout allows.

**Showing a match.** Whether a match with rated terms has a player on both sides needs the sides as well as the terms, so reading terms alone does not judge it. A match can be rated only if both sides have a player: building a match refuses rated terms with an empty side (section 4, "Building a match"). A match from elsewhere that is rated with an empty side still decodes and is stored, but is never rated (design section 4, "Rated needs two sides"). `terms::shown` takes a match's two sides and its terms and gives the terms it is shown with, or none when they cannot be shown: another version, damaged, or rated with an empty side. Unrated terms with an empty side are shown.

`tests/shown_matches.rs` writes `vectors/shown-matches.json`: whole match bodies written with `ciborium-ll`'s encoder, each stating the sides it shows and its terms or none, from how it was built. At least 20 cases each: every version 1 terms between sides of one to three players; unrated and rated terms with either side empty against one to five players; another version, with version 1's fields and alone; and damaged terms. A few bodies that are no match show nothing. The api replays the file through the Python binding's `read_match`. Wrong versions of `terms::shown` must each be caught by at least 20 distinct cases (`./bin/mise run core:shown-terms-mutants`, `mutants/shown-terms/`): rated terms shown with an empty side, only one side checked, unrated terms hidden with an empty side, both sides needing to be empty, rated read backwards, and unreadable terms shown as best of 5.

**Checks.** `tests/terms.rs` writes `vectors/terms.json` from items written with `ciborium-ll`'s encoder, or by hand where the profile refuses them, and each case states what reading it must give, from how it was built. The eight terms of version 1 are all there, and writing each must give its bytes. Every other group has at least 20 cases: another version (0, 2, 3 and numbers on each side of every head size, up to 2⁶⁴ − 1, alone, with version 1's fields, with an extra key, and with fields version 1 refuses); another version in bytes outside the profile, which is damaged; a version, best of or rated that is not a number; no version; a missing field; a best of from 0 to 64 other than 1, 3, 5 and 7, and the head-size numbers; a rated from 2 to 24 and the head-size numbers; an extra key; keys out of order or repeated; a number, key or map count not in its shortest form; bytes outside the profile; not a map; trailing bytes; and truncated terms, of version 1 and of others. Wrong versions of `src/terms.rs` must each be caught (`./bin/mise run core:terms-mutants`): those in `mutants/terms/` by at least 20 distinct cases, and those in `mutants/terms-few/` by at least 4. Version 1 has eight terms, so a mistake that shows only on them, or on the few numbers next to them, cannot be seen 20 times; those wrong versions write a wrong version number, leave out rated when it is 0, always write rated, swap best of and rated, write a length as its place in the list, read best of and rated from each other's keys, round an even best of up, or read version 0 as 1.

## 8. Score values

**Permanent.** The user confirmed this layout on 11 December 2026, before any score was signed with it. A released layout stays readable for ever, so it is never changed: anything new means a new version. `src/score_value.rs` writes and reads it (`score_value::write`, `score_value::read`), with its numbers in `layout::score_value`.

The design gives a `score` record a value and leaves its layout to the product (section 4, "Kinds defined at this layer"). The record carries the value as bytes (section 4, `score` key 10), and decoding a record never reads them: any bytes are a valid value field. Scores are entered a whole game at a time, so a value is one game's score.

The value is one CBOR map in the profile of section 3. Key 0 is the layout's own version, as in terms (section 7); its version is separate from the terms' and from the format version.

**Version 1.**

| Key | Field | Type |
|---|---|---|
| 0 | Layout version | uint, **1** |
| 1 | Points | array of exactly 2 uints, each at most 2³² − 1: the first side's points in the game, then the second side's, the sides as the match record names them. Left out when the game is cleared |

A game won 11 to 9 by the first side is the 7 bytes `a2 00 01 01 82 0b 09`. A cleared game is the 3 bytes `a1 00 01`: the version and nothing else, as an optional field is left out and never written empty (section 4). Clearing empties a game whose entry was made in error; the next score for that game names the clearing entry as replaced, like any other. This layout is the earlier core's (`~/Development/fortymm/core/FORMAT.md`, section 15), unchanged.

**What the layout does not judge.** Whether a game can end that way (to 11, won by 2 clear points, as terms version 1 means), and whether the game is one the match can have, are the app's rules. The design leaves what a valid score is to policy (section 12), and the primitives never refuse a score for breaking the rules of table tennis. The limit of 2³² − 1 points is this implementation's, a limit of the format and not a rule of play. A value carries no game number: that is the record's slot (section 4, `score` key 9).

**Reading** gives the value, or one of two reasons there is none, as for terms:
- **Another version.** The bytes are a map of the profile and key 0, its first entry, is a number other than 1, whatever the rest of the map holds.
- **Damaged.** Anything else: bytes outside the profile, something other than a map, a map without a version or whose version is not a number, or version 1 bytes that are not exactly what writing makes (an extra key, points that are not an array of exactly two numbers, a number past 2³² − 1, trailing bytes).

Whatever reads, writes back to the same bytes. Writing cannot fail: the value it takes holds only numbers the layout allows.

**Checks.** `tests/score_value.rs` writes `vectors/score-values.json` from items written with `ciborium-ll`'s encoder, or by hand where the profile refuses them, and each case states what reading it must give, from how it was built. The good group holds the cleared value and the points of every ordered pair of twelve numbers (0, 1, 9, 11, 13, and each side of every head size up to 2³² − 1), and writing each must give its bytes; the two examples above are checked as written here. Every other group has at least 20 cases: another version (0, 2, 3 and numbers on each side of every head size, up to 2⁶⁴ − 1, with version 1's points, alone, with an extra key, and with three points); another version in bytes outside the profile, which is damaged; a version that is not a number; no version; points that are not an array; an array of 0, 1, 3 or 4 points; a point that is not a number; a point past 2³² − 1, on either side; an extra key, after points and after a cleared value; keys out of order or repeated; a number, key, array count or map count not in its shortest form; bytes outside the profile; not a map; trailing bytes; and truncated values, of version 1 and of others. Wrong versions of `src/score_value.rs` must each be caught (`./bin/mise run core:score-value-mutants`): those in `mutants/score-value/` by at least 20 distinct cases, and those in `mutants/score-value-few/` by at least 2. There is one cleared value, held by one good case and the example above, so a mistake that shows only on it cannot be seen 20 times; those wrong versions write a cleared game as 0 to 0 or with an empty list of points, or read it as 0 to 0.
