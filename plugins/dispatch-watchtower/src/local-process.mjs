import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function cliCommand() {
  return process.env.ORCA_CLI_COMMAND || 'orca'
}

export function quotaPaths(pluginDir = fileURLToPath(new URL('..', import.meta.url)), home = homedir()) {
  const script = ['skills', 'orca-model-routing', 'scripts', 'check_quota.py']
  return [path.resolve(pluginDir, '..', '..', ...script), path.join(home, '.agents', ...script)]
}

export function isFile(file) {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

// Do not forward stderr or exceptions containing process arguments to the panel.
/**
 * @param {string} file
 * @param {string[]} argv
 * @param {{timeout: number, maxBuffer: number, shell: false}} options
 * @returns {Promise<string>}
 */
export function execute(file, argv, options) {
  return new Promise((resolve, reject) => {
    execFile(file, argv, { ...options, shell: false, windowsHide: true, encoding: 'utf8' }, (error, out) => {
      if (error) reject(new Error('Command failed'))
      else resolve(out)
    })
  })
}
