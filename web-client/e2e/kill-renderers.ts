import { readFileSync, readdirSync } from 'node:fs'
import type { BrowserServer } from '@playwright/test'

// Kills every renderer process of the browser `server` runs with SIGKILL, as the operating system kills an app:
// nothing in the page runs again, not even a tab stuck in a loop. The browser process lives on,
// and so does what IndexedDB has committed. Linux only (it reads /proc), as in the web-client
// container. Use it on a browser launched for one test, whose only tabs are the ones to kill.
export function killRenderers(server: BrowserServer): number {
  const root = server.process().pid
  if (root === undefined) throw new Error('the browser has no process id')
  const parents = new Map<number, number>()
  const commands = new Map<number, string>()
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue
    try {
      // The parent pid is the field after the command, which is in parentheses.
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8')
      parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]))
      commands.set(Number(name), readFileSync(`/proc/${name}/cmdline`, 'utf8'))
    } catch {
      // The process ended while being read.
    }
  }
  const descends = (pid: number): boolean => {
    for (let at = parents.get(pid); at !== undefined && at > 1; at = parents.get(at)) {
      if (at === root) return true
    }
    return false
  }
  let killed = 0
  for (const [pid, command] of commands) {
    if (descends(pid) && command.includes('--type=renderer')) {
      process.kill(pid, 'SIGKILL')
      killed += 1
    }
  }
  return killed
}
