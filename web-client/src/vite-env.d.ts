/// <reference types="vite/client" />

interface ImportMetaEnv {
  // The environment number records must carry, in digits (src/device/environment-number.ts).
  readonly VITE_FORTYMM_ENVIRONMENT?: string
}
