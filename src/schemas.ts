// Shared types. zod schemas check what comes from outside our code (model output,
// notes, MCP server responses, eval files); plain TypeScript types describe what we
// build ourselves.

import { z } from 'zod'

// Crosses a trust boundary: the model produced this. Validated at runtime.
export const ToolCall = z.object({
  id: z.string(),
  name: z.string(),
  args: z.record(z.string(), z.unknown()),
  // Opaque provider data that must come back with the call (Gemini's thought
  // signature). Only llm.ts reads or writes it; agent code never touches it.
  extraContent: z.unknown().optional(),
})
export type ToolCall = z.infer<typeof ToolCall>

// Crosses a trust boundary: this is the model's raw turn, normalized by llm.ts.
// Flat object with optional role-specific fields, not a discriminated union —
// start simple, tighten later only if invalid states actually cause bugs.
export const Message = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.string(),
  toolCalls: z.array(ToolCall).optional(),
  toolCallId: z.string().optional(),
  // Opaque raw content blocks (Claude's thinking blocks) that must be replayed
  // unchanged. Only llm.ts reads or writes it, and only the provider that
  // produced it gets it back.
  providerContent: z.unknown().optional(),
})
export type Message = z.infer<typeof Message>

// We author these; they never arrive from outside. `run` is a function, which
// zod cannot validate — plain TypeScript type.
export type Tool<A = unknown> = {
  name: string
  description: string
  parameters: Record<string, unknown>
  input: z.ZodType<A>
  run: (args: A) => Promise<string>
}

// Token counts a provider reports for one chat() call; every field is optional
// because providers differ in what they return.
export type Usage = {
  model?: string
  promptTokens?: number
  completionTokens?: number
  totalTokens?: number
  // Already included in promptTokens; kept apart because cache reads cost a
  // tenth of fresh input.
  cacheReadTokens?: number
  cacheWriteTokens?: number
  // The context size the request was sent with. Only Ollama has a small,
  // configured one worth guarding; hosted providers leave it out.
  contextWindow?: number
}

// We author and emit these ourselves. Discriminated union on `type` so
// consumers get exhaustiveness checking in a switch.
export type AgentEvent =
  | { type: 'model_call'; model: string; messageCount: number }
  // After every chat() call, failed ones included: a refusal or a malformed
  // call still costs time and sometimes tokens. `model` is the one the
  // provider says it served.
  | { type: 'model_result'; model: string; latencyMs: number; usage?: Usage; failed?: true }
  | { type: 'warning'; message: string }
  | { type: 'tool_call'; id: string; name: string; args: unknown }
  | { type: 'tool_result'; id: string; name: string; result: string }
  | { type: 'error'; stage: 'validation' | 'execution' | 'budget'; message: string }
  | { type: 'done'; text: string; steps: number }

export type AgentName = 'notes' | 'email' | 'calendar'

// What the orchestrator's subscriber (the command line) receives: every agent's
// plain AgentEvents wrapped with who produced them, plus one start/end pair per
// agent call. `spanId` ties an agent's events to its start/end; the
// orchestrator's own events carry none.
export type TurnEvent =
  | { type: 'agent_event'; agent: 'orchestrator' | AgentName; spanId?: string; event: AgentEvent }
  | { type: 'agent_start'; agent: AgentName; spanId: string; task: string }
  | {
      type: 'agent_end'
      agent: AgentName
      spanId: string
      latencyMs: number
      result?: AgentResult
      error?: string
    }

// How one runAgent run ended. It never throws, so a failed run looks like an
// ordinary answer unless this is tracked from its events.
export type AgentOutcome = 'done' | 'error' | 'budget'

export type AgentCall = {
  agent: AgentName
  task: string
  outcome: AgentOutcome | 'unavailable'
  summary?: string
  actionsTaken: string[]
  proposal?: ProposalRef
  error?: string
  // Tool failures the agent did not recover from, even if it ended normally.
  toolErrors?: string[]
}

// Built by the orchestrator's code from what the agents returned, never from
// the orchestrator model's own text (apart from `answer`).
export type TurnResult = {
  answer: string
  ended: AgentOutcome
  agentCalls: AgentCall[]
  proposals: ProposalRef[]
}

// Crosses a trust boundary: written in notes/*.md, outside our code, where hostile
// text could be planted. rag/ingest.ts parses it with a strict grammar before this
// validates it, instead of letting a general YAML parser coerce it.
export const NoteFrontmatter = z.object({
  title: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  type: z.enum(['meeting', 'decision', 'design', 'retro', 'one-on-one', 'status', 'internal']),
  project: z.enum(['atlas', 'meridian', 'internal']),
  people: z.array(z.string()),
  tags: z.array(z.string()),
  status: z.enum(['current', 'superseded']),
  supersedes: z.string().optional(),
  superseded_by: z.string().optional(),
})
export type NoteFrontmatter = z.infer<typeof NoteFrontmatter>

// We author these ourselves from an already-validated NoteFrontmatter; plain
// TypeScript types, same reasoning as Tool/AgentEvent above.
export type ParsedNote = {
  source: string
  fileHash: string
  frontmatter: NoteFrontmatter
  body: string
}

export type Section = {
  heading: string
  text: string
}

// Mirrors chromadb's Metadata value union (string | number | boolean | ... |
// null) — kept as a concrete shape here instead of importing chromadb's type
// so rag/ingest.ts's pure functions don't depend on the chromadb package.
export type ChunkMetadata = {
  source: string
  heading: string
  date: string
  dateMs: number
  title: string
  type: NoteFrontmatter['type']
  project: NoteFrontmatter['project']
  status: NoteFrontmatter['status']
  people: string
  tags: string
  chunkIndex: number
  fileHash: string
  supersedes?: string
  supersededBy?: string
}

export type Chunk = {
  id: string
  text: string
  metadata: ChunkMetadata
}

// What search() in rag/retrieve.ts returns. We build it ourselves, so it is a plain
// type; it lives here because the Notes agent uses it too.
export type SearchResult = {
  id: string
  text: string
  source: string
  heading: string
  date: string
  status: ChunkMetadata['status']
  distance: number
  similarity: number
  score: number
  supersedes?: string
  supersededBy?: string
}

// A safe pointer to a proposal held inside the confirmation gate
// (src/safety/confirm.ts). The frozen args never leave the gate; this carries
// only enough for a caller to know what is awaiting a yes/no. `preview` is for
// display convenience — the approval prompt itself must render the gate's own
// copy. Built only by toRef() from a real proposal, never from model text.
export const ProposalRef = z.object({
  id: z.string().min(1),
  kind: z.enum(['gmail_draft', 'calendar_event']),
  preview: z.string(),
})
export type ProposalRef = z.infer<typeof ProposalRef>

// Crosses a trust boundary one level removed from ToolCall/Message: summary
// and details originate from an agent's own chat() output, not code we
// authored the way Tool/AgentEvent are. Grouped with Tool inputs and eval
// cases as zod. actionsTaken is built by the calling agent from
// onEvent, never narrated by the model — a self-reported action log is a
// trust problem once agents have real side effects. `proposal` follows the
// same rule, and needsConfirmation is true exactly when a proposal is present:
// every confirmation corresponds to one explicit proposal.
export const AgentResult = z
  .object({
    summary: z.string(),
    details: z.string(),
    actionsTaken: z.array(z.string()),
    needsConfirmation: z.boolean().optional(),
    proposal: ProposalRef.optional(),
  })
  .refine((r) => (r.needsConfirmation === true) === (r.proposal !== undefined), {
    message: 'needsConfirmation must be true exactly when a proposal is present',
    path: ['needsConfirmation'],
  })
export type AgentResult = z.infer<typeof AgentResult>

// Crosses a trust boundary: read from evals/retrieval.jsonl, external data
// authored line-by-line rather than validated TS. `expected_sources: []`
// marks a negative case (no note should answer this question) — deliberate,
// not a missing field.
export const RetrievalEvalCase = z.object({
  question: z.string().min(1),
  expected_sources: z.array(z.string()),
})
export type RetrievalEvalCase = z.infer<typeof RetrievalEvalCase>

const noLineBreaks = (s: string) => !/[\r\n]/.test(s)

// Crosses a trust boundary: the model fills these in when it proposes a
// draft, so they are validated before a Proposal exists. Fields the draft
// tool accepts but we never want the model to set (cc, bcc, from, htmlBody) are
// absent; zod strips unknown keys.
export const DraftProposalArgs = z.object({
  to: z.array(z.email()).min(1).max(10),
  subject: z.string().min(1).max(200).refine(noLineBreaks, 'subject must be a single line'),
  body: z.string().min(1).max(10_000),
  threadId: z.string().min(1).optional(),
  inReplyTo: z.string().min(1).optional(),
})
export type DraftProposalArgs = z.infer<typeof DraftProposalArgs>

// Datetimes carry an explicit UTC offset; no attendees field on purpose —
// inviting people is an outward-facing side effect this proposal can't ask for.
const OffsetDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/)

export const EventProposalArgs = z
  .object({
    summary: z.string().min(1).max(200).refine(noLineBreaks, 'summary must be a single line'),
    start: OffsetDateTime,
    end: OffsetDateTime,
    description: z.string().max(5_000).optional(),
    location: z.string().max(300).optional(),
  })
  .refine((e) => new Date(e.end).getTime() > new Date(e.start).getTime(), 'end must be after start')
export type EventProposalArgs = z.infer<typeof EventProposalArgs>

const CalendarEventTime = z.object({ dateTime: z.string().optional(), date: z.string().optional() })

// Crosses a trust boundary: google-calendar-mcp's list-events output, whose
// text fields (summary, description, location) are attacker-influenced. Only
// the fields the free-slot logic and the agent's display need; zod strips the
// rest (htmlLink, creator, ...).
export const CalendarEventRaw = z.object({
  id: z.string().optional(),
  summary: z.string().optional(),
  description: z.string().optional(),
  location: z.string().optional(),
  start: CalendarEventTime,
  end: CalendarEventTime,
  status: z.string().optional(),
  transparency: z.string().optional(),
  attendees: z.array(z.object({ self: z.boolean().optional(), responseStatus: z.string().optional() })).optional(),
})
export type CalendarEventRaw = z.infer<typeof CalendarEventRaw>

// totalCount is how many events the server found; a mismatch with what it
// returned means a truncated result.
export const ListEventsResponse = z.object({ events: z.array(CalendarEventRaw), totalCount: z.number().int().optional() })
