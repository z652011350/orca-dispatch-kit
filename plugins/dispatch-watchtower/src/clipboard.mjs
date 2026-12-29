import { spawnSync } from 'node:child_process'

// Components have no clipboard API. Only an explicit Copy request reaches here.
// Never resolve a program from PATH, pass command text as arguments or invoke a shell.
export function writeClipboard(command, run = spawnSync, platform = process.platform) {
  const writer = {
    darwin: '/usr/bin/pbcopy',
    linux: '/usr/bin/wl-copy',
    win32: 'C:\\Windows\\System32\\clip.exe'
  }[platform]
  if (!writer) return false
  const result = run(writer, [], {
    input: command,
    shell: false,
    timeout: 1000,
    windowsHide: true,
    stdio: ['pipe', 'ignore', 'ignore']
  })
  return !result.error && result.status === 0
}
