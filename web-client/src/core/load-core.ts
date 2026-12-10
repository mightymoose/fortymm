import init, {
  account_id,
  apply_reply,
  check_record,
  compress_public_key,
  hello_body,
  hello_world,
  match_body,
  next_batch,
  own_player_id,
  pack,
  see_epoch,
  stored_signature,
  unpack,
  username,
} from 'fortymm-core-wasm'

// The journal's records, as the core's next_batch, apply_reply and see_epoch take and give them. A
// record id is 32 bytes. A journal epoch of null means the journal has never heard one; the
// server's start at 1.
export type RecordKind = 'score' | 'request' | 'grant' | 'player' | 'other' | 'unknown'
export type Answer =
  | { answer: 'holds' }
  | { answer: 'applied' }
  | { answer: 'refused'; reason: number }
export type RecordState =
  | { state: 'held' }
  | { state: 'acknowledged'; answer: Answer }
  // The server holds the record but gave an answer its kind never gets, so none is kept.
  | { state: 'no-answer' }
export type JournalEntry = { id: Uint8Array; kind: RecordKind; state: RecordState }
export type Batch = { ids: Uint8Array[]; epoch: number | null }
export type ReplyAnswer = Answer | { answer: 'retry-later' }
export type ReplyItem = { id: Uint8Array; answer: ReplyAnswer }
export type AppliedReply = { entries: JournalEntry[]; epoch: number; unusable: Uint8Array[] }
export type SeenEpoch = { entries: JournalEntry[]; epoch: number }

// A signed record as it travels: its body's bytes and its 64-byte signature (r then s).
export type SignedRecord = { body: Uint8Array; signature: Uint8Array }
export type Parcel = { environment: bigint; records: SignedRecord[] }

// The core's check of one record (core/FORMAT.md section 4, "Checking a record"). A signer is its
// 33-byte key and its 32-byte account.
export type Signer = { key: Uint8Array; account: Uint8Array }
export type Check =
  | { check: 'passed'; kind: RecordKind; signer: Signer; names: Uint8Array[] }
  // The signer is null when it could not be read.
  | { check: 'failed-decode'; signer: Signer | null }
  | { check: 'failed-signature'; signer: Signer }
export type RecordCheck = {
  // The record id: the SHA-256 of the body.
  id: Uint8Array
  check: Check
  // Why it failed, or null.
  failure: string | null
  // The players it names that `players` gave no account for.
  unresolved: Uint8Array[]
  // The body's kind number when it decodes strictly, or null.
  kindNumber: bigint | null
}

// The core's functions, once its wasm has loaded. Only these work before init() resolves: calling
// the package's exports directly before then throws. A function given bytes or values of the wrong
// form throws an Error saying why.
export interface Core {
  hello_world: () => string
  // The 33-byte compressed form of a public key exported raw by WebCrypto (65 bytes).
  compress_public_key: (uncompressed: Uint8Array) => Uint8Array
  // The account id and own player id (32 bytes each) of a 33-byte compressed public key.
  account_id: (publicKey: Uint8Array) => Uint8Array
  own_player_id: (publicKey: Uint8Array) => Uint8Array
  // The generated username of a 32-byte player id, with a 4- to 16-character suffix.
  username: (playerId: Uint8Array, suffixLength: number) => string
  // What one sync cycle sends from the journal's entries, in journal order: at most `limit` held
  // records, temporary scores last.
  next_batch: (entries: JournalEntry[], epoch: number | null, limit: number) => Batch
  // The journal after a reply the server answered in `replyEpoch`. `unusable` lists the records
  // whose answer their kind never gets, so the fault can be reported.
  apply_reply: (
    entries: JournalEntry[],
    epoch: number | null,
    replyEpoch: number,
    reply: ReplyItem[],
  ) => AppliedReply
  // The journal after a pull carried the server's epoch `seen`: a higher one than the journal's
  // returns every record to held; a journal that never heard one takes it.
  see_epoch: (entries: JournalEntry[], epoch: number | null, seen: number) => SeenEpoch
  // The body of a hello record for the 33-byte `signer` to sign: `random` is 8 bytes from the
  // platform's generator, `clock` the device clock in milliseconds since the Unix epoch, or
  // undefined to leave it out.
  hello_body: (
    signer: Uint8Array,
    environment: number | bigint,
    random: Uint8Array,
    clock: number | bigint | undefined,
  ) => Uint8Array
  // The body of a match record for the 33-byte `signer` to sign, with `signer`, `environment`,
  // `random` and `clock` as for hello_body. `sides` holds two lists of 32-byte player ids, in the
  // order to write them; one may be empty, never both. Throws for two empty sides, a rated match
  // with an empty side, and a body longer than 4,096 bytes. The match id is the id committing it
  // gives.
  match_body: (
    signer: Uint8Array,
    environment: number | bigint,
    random: Uint8Array,
    clock: number | bigint | undefined,
    sides: [Uint8Array[], Uint8Array[]],
    bestOf: 1 | 3 | 5 | 7,
    rated: boolean,
  ) => Uint8Array
  // The 64-byte form a record stores of a signature WebCrypto made (r then s): the same r, and s
  // turned into n - s when it is high. Throws for any other length, and for an r or s of 0 or of n
  // or more. Checks no key or body.
  stored_signature: (signature: Uint8Array) => Uint8Array
  // Checks one record as the server's intake would, in `environment`. `players` gives the account
  // of each player the device knows, as [player, account] pairs.
  check_record: (
    body: Uint8Array,
    signature: Uint8Array,
    environment: number | bigint,
    players: [Uint8Array, Uint8Array][],
  ) => RecordCheck
  // The bytes of a parcel of `records`, in order, for `environment`.
  pack: (environment: bigint, records: SignedRecord[]) => Uint8Array
  // The parcel in `bytes`. Throws "damaged parcel" for bytes that are not one.
  unpack: (bytes: Uint8Array) => Parcel
}

const core: Core = {
  hello_world,
  compress_public_key,
  account_id,
  own_player_id,
  username,
  next_batch,
  apply_reply,
  hello_body,
  match_body,
  stored_signature,
  check_record,
  pack,
  see_epoch,
  unpack,
}

let loading: Promise<Core> | undefined

// Fetches and instantiates the core's .wasm (Vite serves it and resolves its URL) the first time,
// then shares that load. A failed load is forgotten, so the next call tries again.
export function loadCore(): Promise<Core> {
  loading ??= init().then(
    () => core,
    (error: unknown) => {
      loading = undefined
      throw error
    },
  )
  return loading
}
