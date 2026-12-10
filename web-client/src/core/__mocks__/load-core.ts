/// <reference types="node" />
// The core as unit tests see it (setupTests.ts mocks ../load-core.ts with this). jsdom has no fetch
// for file URLs, which init() would use, so the .wasm is loaded from disk instead. A test makes the
// load fail with `vi.mocked(loadCore).mockRejectedValueOnce(...)`.
import { readFileSync } from 'node:fs'
import {
  account_id,
  apply_reply,
  check_record,
  compress_public_key,
  hello_body,
  hello_world,
  initSync,
  match_body,
  next_batch,
  own_player_id,
  pack,
  see_epoch,
  stored_signature,
  unpack,
  username,
} from 'fortymm-core-wasm'
import { vi } from 'vitest'
import type { Core } from '../load-core.ts'

let core: Core | undefined

export const loadCore = vi.fn(async (): Promise<Core> => {
  if (!core) {
    initSync({ module: readFileSync('node_modules/fortymm-core-wasm/fortymm_core_wasm_bg.wasm') })
    core = {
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
      unpack,
      see_epoch,
    }
  }
  return core
})
