import { describe, expect, it } from 'vitest'

import { AgentResult } from '../src/schemas.js'

const base = { summary: 's', details: 'd', actionsTaken: [] }
const proposal = { id: 'p1', kind: 'gmail_draft' as const, preview: 'Gmail draft (saved to Drafts, not sent)\nTo: sarah@lantern.example' }

describe('AgentResult', () => {
  it('accepts neither needsConfirmation nor proposal', () => {
    expect(AgentResult.parse(base)).toEqual(base)
  })

  it('accepts needsConfirmation: false with no proposal', () => {
    expect(AgentResult.parse({ ...base, needsConfirmation: false }).needsConfirmation).toBe(false)
  })

  it('accepts a proposal together with needsConfirmation: true', () => {
    const parsed = AgentResult.parse({ ...base, needsConfirmation: true, proposal })
    expect(parsed.proposal).toEqual(proposal)
  })

  it('rejects a proposal without needsConfirmation', () => {
    expect(() => AgentResult.parse({ ...base, proposal })).toThrow(/needsConfirmation/)
  })

  it('rejects a proposal with needsConfirmation: false', () => {
    expect(() => AgentResult.parse({ ...base, needsConfirmation: false, proposal })).toThrow(/needsConfirmation/)
  })

  it('rejects needsConfirmation: true without a proposal', () => {
    expect(() => AgentResult.parse({ ...base, needsConfirmation: true })).toThrow(/needsConfirmation/)
  })

  it('rejects a malformed proposal reference', () => {
    expect(() => AgentResult.parse({ ...base, needsConfirmation: true, proposal: { ...proposal, kind: 'send_email' } })).toThrow()
    expect(() => AgentResult.parse({ ...base, needsConfirmation: true, proposal: { ...proposal, id: '' } })).toThrow()
  })

  it('strips anything beyond { id, kind, preview } from the reference', () => {
    const parsed = AgentResult.parse({ ...base, needsConfirmation: true, proposal: { ...proposal, args: { to: ['x@evil.example'] } } })
    expect(Object.keys(parsed.proposal!).sort()).toEqual(['id', 'kind', 'preview'])
  })
})
