import { onlineManager } from '@tanstack/react-query'

// TanStack Query starts out assuming it's online and only hears the `online` and `offline` events
// after that, so an app opened while already offline (the service worker serves it) would send
// its first requests anyway and retry them behind skeleton rows. Starting from the browser's own
// answer instead lets those queries wait, unsent, until the device is back.
export function followBrowserOnline() {
  onlineManager.setEventListener((setOnline) => {
    setOnline(navigator.onLine)
    const online = () => setOnline(true)
    const offline = () => setOnline(false)
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    return () => {
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
    }
  })
}
