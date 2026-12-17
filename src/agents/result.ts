import { withConfirmationNotice } from '../safety/confirm.js'
import { AgentResult, type AgentEvent, type ProposalRef } from '../schemas.js'

const MAX_ACTION_CHARS = 300

// actionsTaken comes from real tool_call events, never from model narration.
// Long arguments (a draft body) are clipped so the log stays readable.
export function recordAction(actions: string[], event: AgentEvent, toolNames: readonly string[]): void {
  if (event.type !== 'tool_call' || !toolNames.includes(event.name)) return
  const line = `${event.name}(${JSON.stringify(event.args)})`
  actions.push(line.length > MAX_ACTION_CHARS ? `${line.slice(0, MAX_ACTION_CHARS)}…` : line)
}

// `proposal` is the reference the agent's own tool recorded from the gate. When
// present, the summary always ends with the fixed notice and `details` carries
// the code-built preview, whatever the model's own wording was.
export function buildAgentResult(text: string, actionsTaken: string[], proposal?: ProposalRef): AgentResult {
  return AgentResult.parse({
    summary: proposal ? withConfirmationNotice(text) : text,
    details: proposal ? `${text}\n\nProposed (nothing has been created yet):\n${proposal.preview}` : text,
    actionsTaken,
    ...(proposal ? { needsConfirmation: true, proposal } : {}),
  })
}
