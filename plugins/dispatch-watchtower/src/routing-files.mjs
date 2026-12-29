import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export function configPath() {
  const path = process.env.ORCA_ROUTING_CONFIG || '~/.config/orca-dispatch-kit/routing.json'
  return { path, file: path.startsWith('~/') ? join(homedir(), path.slice(2)) : resolve(path) }
}

function readLocal(file, maxBytes) {
  const info = statSync(file)
  if (!info.isFile() || info.size > maxBytes) throw new Error('Invalid file')
  return readFileSync(file)
}

export function readConfig(file) {
  try {
    const bytes = readLocal(file, 128 * 1024)
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch (error) {
    return error.code === 'ENOENT' ? undefined : null
  }
}

export function catalogBytes() {
  try {
    return readLocal(join(homedir(), '.pi', 'agent', 'models.json'), 4 * 1024 * 1024)
  } catch {
    return new Uint8Array()
  }
}

export function replaceConfig(file, config) {
  const directory = dirname(file)
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const temp = join(directory, '.routing-' + randomUUID() + '.tmp')
  try {
    writeFileSync(temp, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    renameSync(temp, file)
  } catch (error) {
    if (error.code !== 'EEXIST') {
      try {
        unlinkSync(temp)
      } catch {
        /* No temporary file to clean up. */
      }
    }
    throw new Error('Routing write failed')
  }
}
