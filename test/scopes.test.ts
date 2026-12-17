import { describe, expect, it } from 'vitest'

import { GMAIL_REQUIRED_SCOPES, checkGmailTokenScopes } from '../src/mcp/scopes.js'

describe('checkGmailTokenScopes', () => {
  it('requires exactly gmail.readonly and gmail.compose', () => {
    expect([...GMAIL_REQUIRED_SCOPES].sort()).toEqual(['gmail.compose', 'gmail.readonly'])
  })

  it('accepts the exact pair, in either order', () => {
    expect(checkGmailTokenScopes({ scopes: ['gmail.readonly', 'gmail.compose'] })).toEqual({ ok: true, message: expect.stringContaining('gmail.compose') })
    expect(checkGmailTokenScopes({ scopes: ['gmail.compose', 'gmail.readonly'] }).ok).toBe(true)
  })

  it('accepts full scope URLs as Google reports them', () => {
    const urls = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose']
    expect(checkGmailTokenScopes({ scopes: urls }).ok).toBe(true)
  })

  it('fails when compose was not ticked on the consent screen', () => {
    const r = checkGmailTokenScopes({ scopes: ['gmail.readonly'] })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/missing.*gmail\.compose/)
  })

  it('fails when read access is missing, since read_email needs it', () => {
    const r = checkGmailTokenScopes({ scopes: ['gmail.compose'] })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/missing.*gmail\.readonly/)
  })

  it.each([['gmail.send'], ['gmail.modify'], ['mail.google.com'], ['gmail.settings.basic']])('fails on a broader grant (%s)', (extra) => {
    const r = checkGmailTokenScopes({ scopes: ['gmail.readonly', 'gmail.compose', extra] })
    expect(r.ok).toBe(false)
    expect(r.message).toContain(extra)
  })

  it('fails on a token file with no scopes key — the server would then assume its broader defaults', () => {
    const r = checkGmailTokenScopes({ tokens: {} })
    expect(r.ok).toBe(false)
    expect(r.message).toMatch(/no `scopes`/)
  })

  it('fails on non-object input', () => {
    expect(checkGmailTokenScopes(null).ok).toBe(false)
    expect(checkGmailTokenScopes('x').ok).toBe(false)
  })
})
