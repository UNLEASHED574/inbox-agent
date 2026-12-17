import { randomUUID } from 'node:crypto'

import type { McpCallResult } from '../mcp/workspace.js'
import { DraftProposalArgs, EventProposalArgs, type ProposalRef } from '../schemas.js'

// The confirmation gate: writes require confirmation in code.
// Agents can only propose; a proposal is inert data. The one path from a
// proposal to a side effect is resolve(id, 'yes'), which the CLI calls after
// a human answers — agents and the model are never handed resolve(), and this
// file is the only place in src/ that calls Workspace.callWriteTool().

export type ProposalKind = 'gmail_draft' | 'calendar_event'

export type Proposal =
  | Readonly<{ id: string; kind: 'gmail_draft'; args: Readonly<DraftProposalArgs>; preview: string }>
  | Readonly<{ id: string; kind: 'calendar_event'; args: Readonly<EventProposalArgs>; preview: string }>

// Added by code to an agent's summary whenever it holds a proposal, because a model's
// own wording can read as if the action had already happened.
export const CONFIRMATION_NOTICE = 'Awaiting your confirmation — nothing has been created yet.'

export function withConfirmationNotice(summary: string): string {
  if (summary.endsWith(CONFIRMATION_NOTICE)) return summary
  return summary ? `${summary}\n\n${CONFIRMATION_NOTICE}` : CONFIRMATION_NOTICE
}

// gmail-mcp labels its own output with <untrusted-tool-output> tags; that is a
// third party's marker, so it is removed before the text is shown to the user.
function plainToolText(text: string): string {
  return text.replace(/<\/?untrusted-tool-output>/g, '').trim()
}

// The only place a ProposalRef is built: id, kind and preview, never args.
export function toRef(proposal: Proposal): ProposalRef {
  return { id: proposal.id, kind: proposal.kind, preview: proposal.preview }
}

export type ProposalStatus = 'pending' | 'executing' | 'executed' | 'rejected' | 'failed'

export type Resolution = { status: 'executed' | 'rejected' | 'failed'; message: string }

export type ConfirmationGate = {
  proposeDraft(args: unknown): Proposal
  proposeEvent(args: unknown): Proposal
  pending(): Proposal[]
  status(id: string): ProposalStatus
  resolve(id: string, decision: 'yes' | 'no'): Promise<Resolution>
}

export type GateOptions = {
  newId?: () => string
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const v of Object.values(value)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}

// Built from validated args by us, never narrated by the model: what the user
// is asked to approve is exactly what will run.
function draftPreview(a: DraftProposalArgs): string {
  return [
    'Gmail draft (saved to Drafts, not sent)',
    `To: ${a.to.join(', ')}`,
    `Subject: ${a.subject}`,
    '',
    a.body,
  ].join('\n')
}

function eventPreview(a: EventProposalArgs): string {
  return [
    'Calendar event',
    `Title: ${a.summary}`,
    `Start: ${a.start}`,
    `End: ${a.end}`,
    ...(a.location ? [`Location: ${a.location}`] : []),
    ...(a.description ? ['', a.description] : []),
  ].join('\n')
}

export function createConfirmationGate(workspace: { callWriteTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> }, opts: GateOptions = {}): ConfirmationGate {
  const newId = opts.newId ?? (() => randomUUID().slice(0, 8))
  const proposals = new Map<string, { proposal: Proposal; status: ProposalStatus }>()

  function store(proposal: Proposal): Proposal {
    proposals.set(proposal.id, { proposal, status: 'pending' })
    return proposal
  }

  function entry(id: string) {
    const e = proposals.get(id)
    if (!e) throw new Error(`confirm: unknown proposal "${id}"`)
    return e
  }

  return {
    proposeDraft(raw) {
      const args = deepFreeze(DraftProposalArgs.parse(raw))
      return store(deepFreeze({ id: newId(), kind: 'gmail_draft', args, preview: draftPreview(args) }))
    },

    proposeEvent(raw) {
      const args = deepFreeze(EventProposalArgs.parse(raw))
      return store(deepFreeze({ id: newId(), kind: 'calendar_event', args, preview: eventPreview(args) }))
    },

    pending() {
      return [...proposals.values()].filter((e) => e.status === 'pending').map((e) => e.proposal)
    },

    status(id) {
      return entry(id).status
    },

    async resolve(id, decision) {
      const e = entry(id)
      // Strict equality on purpose: "Yes", true, 1 and friends are not an
      // approval, and a malformed answer leaves the proposal pending.
      if (decision !== 'yes' && decision !== 'no') {
        throw new Error(`confirm: decision must be exactly "yes" or "no"`)
      }
      if (e.status !== 'pending') {
        throw new Error(`confirm: proposal "${id}" is already ${e.status}`)
      }
      if (e.proposal.kind !== 'gmail_draft' && decision === 'yes') {
        throw new Error(`confirm: a ${e.proposal.kind} proposal cannot be executed yet`)
      }

      if (decision === 'no') {
        e.status = 'rejected'
        return { status: 'rejected', message: 'Rejected — nothing was written.' }
      }

      // Set before awaiting so two concurrent "yes" answers can't both run.
      e.status = 'executing'
      const { to, subject, body, threadId, inReplyTo } = e.proposal.args as DraftProposalArgs
      try {
        const result = await workspace.callWriteTool('draft_email', {
          to,
          subject,
          body,
          ...(threadId ? { threadId } : {}),
          ...(inReplyTo ? { inReplyTo } : {}),
        })
        e.status = result.isError ? 'failed' : 'executed'
        return { status: e.status, message: plainToolText(result.text) }
      } catch (err) {
        e.status = 'failed'
        return { status: 'failed', message: err instanceof Error ? err.message : String(err) }
      }
    },
  }
}
