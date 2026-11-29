import { onlineManager } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

const subscribe = (onChange: () => void) => onlineManager.subscribe(onChange)
const isOnline = () => onlineManager.isOnline()

// Whether TanStack Query thinks the device is online, kept current.
export function useOnline() {
  return useSyncExternalStore(subscribe, isOnline)
}
