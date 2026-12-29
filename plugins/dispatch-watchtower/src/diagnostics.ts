import { messages } from './i18n'
import type { Diagnostic, Locale } from './protocol'

const helper = 'python3 ~/.agents/skills/orca-model-routing/scripts/ask_session.py'

export function validSessionId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(id)
}

// Session identifiers and dispatch identifiers are different namespaces.
export function diagnostic(request: Diagnostic, locale: Locale = 'en'): string {
  if (request?.kind === 'workers') return 'orca orchestration worker-list --terminal-state active --json'
  if (request?.kind === 'live') return 'orca worktree ps --since 1d --environment local'
  if (request?.kind !== 'session') throw new Error('Unknown diagnostic')
  if (!validSessionId(request.sessionId)) throw new Error('Invalid session ID')
  return `${helper} ask "${request.sessionId}" "${messages[locale].prompt}"`
}
