import init, {
  account_id,
  apply_reply,
  compress_public_key,
  hello_world,
  next_batch,
  own_player_id,
  username,
} from 'fortymm-core-wasm'

// The journal's records, as the core's next_batch and apply_reply take and give them. A record id
// is 32 bytes. A journal epoch of null means the journal has never heard one; the server's start
// at 1.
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
}

const core: Core = {
  hello_world,
  compress_public_key,
  account_id,
  own_player_id,
  username,
  next_batch,
  apply_reply,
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
