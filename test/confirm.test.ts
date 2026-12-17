import { describe, expect, it, vi } from 'vitest'

import { CONFIRMATION_NOTICE, createConfirmationGate, toRef, withConfirmationNotice } from '../src/safety/confirm.js'

const draft = { to: ['sarah@lantern.example'], subject: 'Re: Design review', body: 'Thursday works.' }
const event = { summary: 'Review with Sarah', start: '2026-10-15T14:00:00-05:00', end: '2026-10-15T14:30:00-05:00' }

function setup(result: { text: string; isError: boolean } = { text: 'Draft created: r-123', isError: false }) {
  const callWriteTool = vi.fn(async (_name: string, _args: Record<string, unknown>) => result)
  let n = 0
  const gate = createConfirmationGate({ callWriteTool }, { newId: () => `p${++n}` })
  return { gate, callWriteTool }
}

describe('proposing', () => {
  it('creates a pending proposal with a code-built preview and writes nothing', () => {
    const { gate, callWriteTool } = setup()
    const p = gate.proposeDraft(draft)
    expect(p).toMatchObject({ id: 'p1', kind: 'gmail_draft' })
    expect(p.preview).toContain('To: sarah@lantern.example')
    expect(p.preview).not.toContain('Cc:')
    expect(p.preview).toContain('Subject: Re: Design review')
    expect(p.preview).toContain('Thursday works.')
    expect(gate.status('p1')).toBe('pending')
    expect(gate.pending().map((x) => x.id)).toEqual(['p1'])
    expect(callWriteTool).not.toHaveBeenCalled()
  })

  it('rejects malformed model-supplied args before a proposal exists', () => {
    const { gate } = setup()
    expect(() => gate.proposeDraft({ ...draft, to: [] })).toThrow()
    expect(() => gate.proposeDraft({ ...draft, to: ['not-an-address'] })).toThrow()
    expect(() => gate.proposeDraft({ ...draft, subject: 'hi\nBcc: evil@example.com' })).toThrow()
    expect(() => gate.proposeEvent({ ...event, end: '2026-10-15T13:00:00-05:00' })).toThrow()
    expect(() => gate.proposeEvent({ ...event, start: 'tomorrow 3pm' })).toThrow()
    expect(gate.pending()).toEqual([])
  })

  it('freezes the proposal so what the user saw is what runs', async () => {
    const { gate, callWriteTool } = setup()
    const p = gate.proposeDraft(draft)
    expect(() => {
      ;(p.args as { subject: string }).subject = 'changed after review'
    }).toThrow(TypeError)
    await gate.resolve('p1', 'yes')
    expect(callWriteTool.mock.calls[0][1]).toMatchObject({ subject: 'Re: Design review' })
  })
})

describe('resolving', () => {
  it('runs draft_email exactly once, with only the approved fields (no cc/bcc/from), on an explicit yes', async () => {
    const { gate, callWriteTool } = setup()
    gate.proposeDraft({ ...draft, threadId: 't-1', inReplyTo: '<abc@host>', ...({ cc: ['y@evil.example'], bcc: ['x@evil.example'], from: 'boss@lantern.example' } as object) })
    const outcome = await gate.resolve('p1', 'yes')
    expect(callWriteTool).toHaveBeenCalledTimes(1)
    expect(callWriteTool).toHaveBeenCalledWith('draft_email', {
      to: ['sarah@lantern.example'],
      subject: 'Re: Design review',
      body: 'Thursday works.',
      threadId: 't-1',
      inReplyTo: '<abc@host>',
    })
    expect(outcome).toMatchObject({ status: 'executed', message: 'Draft created: r-123' })
    expect(gate.status('p1')).toBe('executed')
    expect(gate.pending()).toEqual([])
  })

  it('a no never reaches the workspace', async () => {
    const { gate, callWriteTool } = setup()
    gate.proposeDraft(draft)
    expect((await gate.resolve('p1', 'no')).status).toBe('rejected')
    expect(callWriteTool).not.toHaveBeenCalled()
    expect(gate.status('p1')).toBe('rejected')
  })

  it.each([['Yes'], ['y'], [true], [1], [''], [undefined], [null], ['yes ']])('anything but exactly "yes" or "no" (%j) throws and leaves it pending', async (value) => {
    const { gate, callWriteTool } = setup()
    gate.proposeDraft(draft)
    await expect(gate.resolve('p1', value as never)).rejects.toThrow(/decision/)
    expect(callWriteTool).not.toHaveBeenCalled()
    expect(gate.status('p1')).toBe('pending')
  })

  it('cannot resolve the same proposal twice', async () => {
    const { gate, callWriteTool } = setup()
    gate.proposeDraft(draft)
    await gate.resolve('p1', 'yes')
    await expect(gate.resolve('p1', 'yes')).rejects.toThrow(/already executed/)
    expect(callWriteTool).toHaveBeenCalledTimes(1)
  })

  it('two concurrent yes answers create one draft', async () => {
    const { gate, callWriteTool } = setup()
    gate.proposeDraft(draft)
    const results = await Promise.allSettled([gate.resolve('p1', 'yes'), gate.resolve('p1', 'yes')])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(callWriteTool).toHaveBeenCalledTimes(1)
  })

  it('a rejected proposal cannot be approved later', async () => {
    const { gate, callWriteTool } = setup()
    gate.proposeDraft(draft)
    await gate.resolve('p1', 'no')
    await expect(gate.resolve('p1', 'yes')).rejects.toThrow(/already rejected/)
    expect(callWriteTool).not.toHaveBeenCalled()
  })

  it('throws for an unknown proposal id', async () => {
    const { gate } = setup()
    await expect(gate.resolve('nope', 'yes')).rejects.toThrow(/unknown proposal/)
  })

  it('an event proposal is not executable in this milestone, even on a yes', async () => {
    const { gate, callWriteTool } = setup()
    const p = gate.proposeEvent(event)
    expect(p.kind).toBe('calendar_event')
    expect(p.preview).toContain('Review with Sarah')
    await expect(gate.resolve('p1', 'yes')).rejects.toThrow(/cannot be executed/)
    expect(callWriteTool).not.toHaveBeenCalled()
    expect(gate.status('p1')).toBe('pending')
  })

  it('a tool-level error marks the proposal failed and is not retried', async () => {
    const { gate, callWriteTool } = setup({ text: 'quota exceeded', isError: true })
    gate.proposeDraft(draft)
    const outcome = await gate.resolve('p1', 'yes')
    expect(outcome).toMatchObject({ status: 'failed', message: 'quota exceeded' })
    await expect(gate.resolve('p1', 'yes')).rejects.toThrow(/already failed/)
    expect(callWriteTool).toHaveBeenCalledTimes(1)
  })

  it('a thrown error from the workspace also ends as failed, not as a crash', async () => {
    const callWriteTool = vi.fn(async () => {
      throw new Error('gmail MCP server is not running')
    })
    const gate = createConfirmationGate({ callWriteTool }, { newId: () => 'p1' })
    gate.proposeDraft(draft)
    expect(await gate.resolve('p1', 'yes')).toMatchObject({ status: 'failed', message: expect.stringContaining('not running') })
  })
})

describe('resolution messages', () => {
  it("strips the Gmail server's own untrusted-output wrapper from the message shown to the user", async () => {
    const { gate } = setup({ text: '<untrusted-tool-output>\nEmail draft created successfully with ID: r-5326\n</untrusted-tool-output>', isError: false })
    gate.proposeDraft(draft)
    const outcome = await gate.resolve('p1', 'yes')
    expect(outcome).toEqual({ status: 'executed', message: 'Email draft created successfully with ID: r-5326' })
  })

  it('does the same for a failure message', async () => {
    const { gate } = setup({ text: '<untrusted-tool-output>quota exceeded</untrusted-tool-output>', isError: true })
    gate.proposeDraft(draft)
    expect((await gate.resolve('p1', 'yes')).message).toBe('quota exceeded')
  })
})

describe('toRef', () => {
  it('exposes only id, kind and preview — never the args', () => {
    const { gate } = setup()
    const p = gate.proposeDraft({ ...draft, threadId: 't-1' })
    const ref = toRef(p)
    expect(ref).toEqual({ id: 'p1', kind: 'gmail_draft', preview: p.preview })
    expect(Object.keys(ref).sort()).toEqual(['id', 'kind', 'preview'])
    expect(JSON.parse(JSON.stringify(ref))).toEqual(ref)
  })

  it('works for an event proposal and does not make it executable', async () => {
    const { gate } = setup()
    const ref = toRef(gate.proposeEvent(event))
    expect(ref.kind).toBe('calendar_event')
    await expect(gate.resolve(ref.id, 'yes')).rejects.toThrow(/cannot be executed/)
  })
})

describe('withConfirmationNotice', () => {
  it('appends the fixed notice after the model text', () => {
    expect(withConfirmationNotice('I proposed it.')).toBe(`I proposed it.\n\n${CONFIRMATION_NOTICE}`)
    expect(CONFIRMATION_NOTICE).toBe('Awaiting your confirmation — nothing has been created yet.')
  })

  it('still states the notice when the model text is empty or claims the opposite', () => {
    expect(withConfirmationNotice('')).toBe(CONFIRMATION_NOTICE)
    const out = withConfirmationNotice("Done — I've scheduled it.")
    expect(out.endsWith(CONFIRMATION_NOTICE)).toBe(true)
  })

  it('does not stack a second notice', () => {
    const once = withConfirmationNotice('x')
    expect(withConfirmationNotice(once)).toBe(once)
  })
})
