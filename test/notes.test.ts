import { describe, expect, it, vi } from 'vitest'
import type { SearchResult } from '../src/schemas.js'

vi.mock('../src/llm.js', () => ({ chat: vi.fn() }))
vi.mock('../src/rag/retrieve.js', () => ({ search: vi.fn() }))

const { chat } = await import('../src/llm.js')
const { search } = await import('../src/rag/retrieve.js')
const { runNotesAgent, searchNotesTool, formatResultsForModel } = await import('../src/agents/notes.js')

const NOW = Date.parse('2026-09-27T00:00:00.000Z')

function makeResult(overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    id: 'fixture.md#0',
    text: 'Some note body.',
    source: 'fixture.md',
    heading: 'Decision',
    date: '2026-08-11',
    status: 'current',
    distance: 0.5,
    similarity: 0.75,
    score: 0.8,
    ...overrides,
  }
}

// --- search_notes: schema -------------------------------------------------

describe('searchNotesTool — input schema', () => {
  const tool = searchNotesTool(NOW)

  it('accepts a bare query', () => {
    expect(tool.input.parse({ query: 'pagination' })).toEqual({ query: 'pagination' })
  })

  it('accepts an optional k within 1-10', () => {
    expect(tool.input.parse({ query: 'pagination', k: 3 })).toEqual({ query: 'pagination', k: 3 })
  })

  it('rejects a missing query', () => {
    expect(() => tool.input.parse({})).toThrow()
  })

  it('rejects an empty query', () => {
    expect(() => tool.input.parse({ query: '' })).toThrow()
  })

  it('rejects k below 1 or above 10', () => {
    expect(() => tool.input.parse({ query: 'x', k: 0 })).toThrow()
    expect(() => tool.input.parse({ query: 'x', k: 11 })).toThrow()
  })

  it('coerces a numeric-string k (observed live from both 3b and 8b via Ollama tool-calling)', () => {
    expect(tool.input.parse({ query: 'x', k: '5' })).toEqual({ query: 'x', k: 5 })
  })

  it('still rejects a genuinely non-numeric k', () => {
    expect(() => tool.input.parse({ query: 'x', k: 'not-a-number' })).toThrow()
  })
})

// --- search_notes: calling search() ----------------------------------------

describe('searchNotesTool — run()', () => {
  it('calls search with only { now } when the model omits k', async () => {
    vi.mocked(search).mockResolvedValue([])
    await searchNotesTool(NOW).run({ query: 'rate limits' })
    expect(search).toHaveBeenCalledWith('rate limits', { now: NOW })
  })

  it('passes k through when the model provides it, never overriding it itself', async () => {
    vi.mocked(search).mockResolvedValue([])
    await searchNotesTool(NOW).run({ query: 'API redesign', k: 8 })
    expect(search).toHaveBeenCalledWith('API redesign', { k: 8, now: NOW })
  })
})

// --- formatResultsForModel ---------------------------------------------------

describe('formatResultsForModel', () => {
  it('returns an explicit message for no results', () => {
    expect(formatResultsForModel([])).toBe('No notes matched this query.')
  })

  it('shows source/date/status/heading and wraps note text as untrusted, with no numeric scores', () => {
    const formatted = formatResultsForModel([
      makeResult({ source: 'aug.md', status: 'current', supersedes: 'june.md', text: 'Cursor pagination replaces offset.' }),
    ])
    expect(formatted).toContain('source: aug.md')
    expect(formatted).toContain('date: 2026-08-11')
    expect(formatted).toContain('status: current')
    expect(formatted).toContain('section: Decision')
    expect(formatted).toContain('(supersedes: june.md)')
    expect(formatted).toMatch(/\[untrusted content from notes id=[0-9a-f]{8}\]/)
    expect(formatted).toMatch(/\[\/untrusted content id=[0-9a-f]{8}\]/)
    expect(formatted).toContain('Cursor pagination replaces offset.')
    expect(formatted).not.toContain('distance')
    expect(formatted).not.toContain('similarity')
    expect(formatted).not.toContain('score')
  })

  it('shows both sides of a supersession pair', () => {
    const formatted = formatResultsForModel([
      makeResult({ source: 'aug.md', status: 'current', supersedes: 'june.md' }),
      makeResult({ source: 'june.md', status: 'superseded', supersededBy: 'aug.md' }),
    ])
    expect(formatted).toContain('source: aug.md')
    expect(formatted).toContain('status: current')
    expect(formatted).toContain('(supersedes: june.md)')
    expect(formatted).toContain('source: june.md')
    expect(formatted).toContain('status: superseded')
    expect(formatted).toContain('(superseded by: aug.md)')
  })
})

// --- runNotesAgent: wraps runAgent, builds AgentResult ------------------------

describe('runNotesAgent', () => {
  it('returns an AgentResult with no actionsTaken when the model answers without searching', async () => {
    vi.mocked(chat).mockResolvedValueOnce({ role: 'assistant', content: 'Direct answer.' })

    const result = await runNotesAgent('some question', { now: NOW })

    expect(result.summary).toBe('Direct answer.')
    expect(result.details).toBe('Direct answer.')
    expect(result.actionsTaken).toEqual([])
    expect(result.needsConfirmation).toBeUndefined()
  })

  it('records one actionsTaken entry for a single search_notes call', async () => {
    vi.mocked(search).mockResolvedValue([makeResult()])
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'search_notes', args: { query: 'API keys' } }],
      })
      .mockResolvedValueOnce({ role: 'assistant', content: 'Keys work until 2027-03-31.' })

    const result = await runNotesAgent('How long do API keys keep working?', { now: NOW })

    expect(result.actionsTaken).toEqual([`search_notes({"query":"API keys"})`])
    expect(result.summary).toContain('2027-03-31')
  })

  it('records two actionsTaken entries in order for a multi-source question', async () => {
    vi.mocked(search).mockResolvedValue([makeResult()])
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'search_notes', args: { query: 'versioning decision' } }],
      })
      .mockResolvedValueOnce({
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_2', name: 'search_notes', args: { query: 'auth decision' } }],
      })
      .mockResolvedValueOnce({ role: 'assistant', content: 'Combined answer.' })

    const result = await runNotesAgent('What did I decide about the API redesign?', { now: NOW })

    expect(result.actionsTaken).toHaveLength(2)
    expect(result.actionsTaken[0]).toContain('versioning decision')
    expect(result.actionsTaken[1]).toContain('auth decision')
    expect(result.summary).toBe('Combined answer.')
  })

  it('does not log actionsTaken for a tool call that failed validation', async () => {
    vi.mocked(chat)
      .mockResolvedValueOnce({
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'search_notes', args: {} }], // missing required "query"
      })
      .mockResolvedValueOnce({ role: 'assistant', content: 'Fallback answer.' })

    const result = await runNotesAgent('bad tool call', { now: NOW })

    expect(result.actionsTaken).toEqual([])
    expect(result.summary).toBe('Fallback answer.')
  })

  it('forwards caller-supplied onEvent alongside its own internal listener', async () => {
    vi.mocked(chat).mockResolvedValueOnce({ role: 'assistant', content: 'ok' })
    const events: string[] = []

    await runNotesAgent('q', { now: NOW, onEvent: (e) => events.push(e.type) })

    expect(events).toContain('model_call')
    expect(events).toContain('done')
  })
})
