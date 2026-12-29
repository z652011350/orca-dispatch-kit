import { validModel } from './routing-schema'

// JSON punctuation in UTF-8.
const QUOTE = 34,
  ESCAPE = 92,
  COMMA = 44,
  COLON = 58
const OBJECT = 123,
  END_OBJECT = 125,
  ARRAY = 91,
  END_ARRAY = 93
const SPACE = [9, 10, 13, 32]
const SEPARATORS = [...SPACE, COMMA, END_ARRAY, END_OBJECT]

// Walk the JSON structure as bytes. Decode only provider keys and direct models[].id
// strings. Unknown values (including entire nested objects) are never materialized.
export function piModels(bytes: Uint8Array): string[] {
  const ids = new Set<string>()
  let pos = 0
  const decoder = new TextDecoder('utf-8', { fatal: true })
  function invalid(): never {
    throw new Error('Invalid catalog')
  }
  function peek() {
    while (SPACE.includes(bytes[pos])) pos++
    return bytes[pos]
  }
  function take(char: number) {
    if (peek() !== char) invalid()
    pos++
  }
  function stringEnd() {
    take(QUOTE)
    const start = pos - 1
    while (pos < bytes.length) {
      const char = bytes[pos++]
      if (char === QUOTE) return start
      if (char === ESCAPE) pos++
      if (char < 32) invalid()
    }
    return invalid()
  }
  function decode(start: number): string {
    if (pos - start > 1202) return ''
    return JSON.parse(decoder.decode(bytes.subarray(start, pos)))
  }
  function keyIs(start: number, key: string) {
    if (pos - start !== key.length + 2) return false
    for (let i = 0; i < key.length; i++) if (bytes[start + i + 1] !== key.charCodeAt(i)) return false
    return true
  }
  type Scope = 'root' | 'providers' | 'provider' | 'models' | 'model' | 'id' | 'skip'
  function walk(scope: Scope, provider = '', depth = 0) {
    if (depth > 64) invalid()
    const char = peek()
    if (char === QUOTE) {
      const start = stringEnd()
      if (scope === 'id' && ids.size < 200) {
        const model = decode(start)
        const full = provider + '/' + model
        if (validModel(model) && validModel(full)) ids.add(full)
      }
      return
    }
    if (char !== OBJECT && char !== ARRAY) {
      // Skip a scalar, without converting it to a JS value.
      const start = pos
      while (pos < bytes.length && !SEPARATORS.includes(bytes[pos])) pos++
      if (pos === start) invalid()
      return
    }
    const object = char === OBJECT
    const end = object ? END_OBJECT : END_ARRAY
    pos++
    if (peek() !== end) {
      for (;;) {
        let child: Scope = 'skip'
        let name = provider
        if (object) {
          const key = stringEnd()
          if (scope === 'root' && keyIs(key, 'providers')) child = 'providers'
          if (scope === 'providers') {
            name = decode(key)
            if (validModel(name) && !name.includes('/')) child = 'provider'
          }
          if (scope === 'provider' && keyIs(key, 'models')) child = 'models'
          if (scope === 'model' && keyIs(key, 'id')) child = 'id'
          take(COLON)
        } else if (scope === 'models') child = 'model'
        walk(child, name, depth + 1)
        if (peek() !== COMMA) break
        pos++
      }
    }
    take(end)
  }
  try {
    walk('root')
    if (peek() !== undefined) return []
    return [...ids].sort()
  } catch {
    return []
  }
}
