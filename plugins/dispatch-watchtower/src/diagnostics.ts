import type { Diagnostic } from './protocol'

const helper = 'python3 skills/orca-model-routing/scripts/ask_session.py'

// Session identifiers and dispatch identifiers are different namespaces.
export function diagnostic(request: Diagnostic): string {
  if (request?.kind === 'workers') return 'orca orchestration worker-list --terminal-state active --json'
  if (request?.kind !== 'session') throw new Error('Unknown diagnostic')
  const id = request.sessionId
  if (typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/.test(id)) {
    return `${helper} ask "${id}" "What blocked progress and what remains unverified?"`
  }
  return `${helper} search "failure" --limit 10`
}
