/// <reference types="node" />
// Signing facts for the journal's tests, worked out apart from the code under test: the P-256
// group order from its published value (SEC 2 version 2, section 2.4.2) and BigInt arithmetic for
// s, Node's own crypto (OpenSSL) to verify a signature, and the kept device key read straight from
// IndexedDB.
import { createPublicKey, verify } from 'node:crypto'

// The order of the P-256 group, and (n - 1) / 2, the largest low s.
export const n = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n
export const halfN = (n - 1n) / 2n

export function bigintOf(bytes: Uint8Array): bigint {
  return BigInt(`0x${Buffer.from(bytes).toString('hex') || '0'}`)
}

function bytes32(value: bigint): Uint8Array {
  return Uint8Array.from(Buffer.from(value.toString(16).padStart(64, '0'), 'hex'))
}

export function sOf(signature: Uint8Array): bigint {
  return bigintOf(signature.slice(32))
}

// The same signature with s replaced: `high` makes it the high one of s and n - s.
export function withHighS(signature: Uint8Array): Uint8Array {
  const s = sOf(signature)
  const high = s > halfN ? s : n - s
  const out = new Uint8Array(64)
  out.set(signature.slice(0, 32))
  out.set(bytes32(high), 32)
  return out
}

// The 33-byte compressed form of a public key WebCrypto exports raw (65 bytes): 0x02 for an even
// Y, 0x03 for an odd one, then X (SEC 1 version 2, section 2.3.3).
export function compressed(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(33)
  out[0] = 2 + (raw[64]! & 1)
  out.set(raw.slice(1, 33), 1)
  return out
}

// Whether OpenSSL takes `signature` (64 bytes, r then s) as `publicKey`'s ECDSA P-256 SHA-256
// signature of `body`. OpenSSL accepts either form of s.
export async function opensslVerifies(
  publicKey: CryptoKey,
  body: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  const spki = Buffer.from(await crypto.subtle.exportKey('spki', publicKey))
  const key = createPublicKey({ key: spki, format: 'der', type: 'spki' })
  return verify('sha256', body, { key, dsaEncoding: 'ieee-p1363' }, signature)
}

// The device key as kept (device-key.ts's database), read straight from IndexedDB, or undefined.
export async function readDeviceKey(): Promise<{ privateKey: CryptoKey; publicKey: CryptoKey } | undefined> {
  const names = (await indexedDB.databases()).map((database) => database.name)
  if (!names.includes('fortymm-device-key')) return undefined
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('fortymm-device-key')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    if (!database.objectStoreNames.contains('keys')) return undefined
    return await new Promise((resolve, reject) => {
      const request = database.transaction('keys', 'readonly').objectStore('keys').get('signing')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } finally {
    database.close()
  }
}

// How many device keys are kept.
export async function keyCount(): Promise<number> {
  const names = (await indexedDB.databases()).map((database) => database.name)
  if (!names.includes('fortymm-device-key')) return 0
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('fortymm-device-key')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    if (!database.objectStoreNames.contains('keys')) return 0
    return await new Promise<number>((resolve, reject) => {
      const request = database.transaction('keys', 'readonly').objectStore('keys').count()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  } finally {
    database.close()
  }
}

// The compressed public key of the kept device key.
export async function deviceSigner(): Promise<Uint8Array> {
  const pair = await readDeviceKey()
  if (pair === undefined) throw new Error('no device key is kept')
  return compressed(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
}
