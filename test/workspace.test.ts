import { readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import { describe, expect, it, vi } from 'vitest'

import {
  buildServerSpecs,
  connectWorkspace,
  GMAIL_ALLOWED_TOOLS,
  GMAIL_READ_TOOLS,
  GMAIL_WRITE_TOOLS,
  CALENDAR_ALLOWED_TOOLS,
  type ServerId,
  type ServerSpec,
} from '../src/mcp/workspace.js'

// No process spawning and no network anywhere in this file: connectWorkspace
// always receives a transportFactory that hands back one end of an
// InMemoryTransport pair, wired to a small fake MCP server on the other end.
// The protocol path (initialize, tools/list, tools/call) is real; only the
// child process and Google are faked.

// --- buildServerSpecs: pure, no connection -------------------------------

function fakeEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const outside = path.join(os.tmpdir(), 'inbox-agent-test-secrets')
  return {
    GOOGLE_OAUTH_CLIENT_PATH: path.join(outside, 'credentials.json'),
    GMAIL_TOKEN_PATH: path.join(outside, 'gmail-token.json'),
    CALENDAR_TOKEN_PATH: path.join(outside, 'calendar-token.json'),
    ...overrides,
  }
}

const REPO_ROOT = '/repo'

describe('buildServerSpecs', () => {
  it('builds a spec per server with the expected command and allowlist', () => {
    const specs = buildServerSpecs(fakeEnv(), REPO_ROOT)
    const gmail = specs.find((s) => s.id === 'gmail')!
    const calendar = specs.find((s) => s.id === 'calendar')!

    expect(gmail.command).toBe('npx')
    expect(gmail.args).toEqual(['--no', 'gmail-mcp'])
    expect(gmail.allowedTools).toEqual(GMAIL_ALLOWED_TOOLS)

    expect(calendar.command).toBe('npx')
    expect(calendar.args).toContain('--enable-tools')
    expect(calendar.args.at(-1)).toBe(CALENDAR_ALLOWED_TOOLS.join(','))
    expect(calendar.allowedTools).toEqual(CALENDAR_ALLOWED_TOOLS)
  })

  it('throws when a required secret env var is missing', () => {
    const env = fakeEnv()
    delete env.GOOGLE_OAUTH_CLIENT_PATH
    expect(() => buildServerSpecs(env, REPO_ROOT)).toThrow(/GOOGLE_OAUTH_CLIENT_PATH/)
  })

  it('refuses a secret path that resolves inside the repo', () => {
    const env = fakeEnv({ GMAIL_TOKEN_PATH: path.join(REPO_ROOT, 'gmail-token.json') })
    expect(() => buildServerSpecs(env, REPO_ROOT)).toThrow(/resolves inside the repo/)
  })

  it('expands a leading ~ against the home directory', () => {
    const env = fakeEnv({ CALENDAR_TOKEN_PATH: '~/inbox-agent-test/calendar-token.json' })
    const specs = buildServerSpecs(env, REPO_ROOT)
    const calendar = specs.find((s) => s.id === 'calendar')!
    expect(calendar.env.GOOGLE_CALENDAR_MCP_TOKEN_PATH).toBe(path.join(os.homedir(), 'inbox-agent-test/calendar-token.json'))
  })

  it("the shared OAuth client path reaches both servers, but each server's token path stays separate", () => {
    const specs = buildServerSpecs(fakeEnv(), REPO_ROOT)
    const gmail = specs.find((s) => s.id === 'gmail')!
    const calendar = specs.find((s) => s.id === 'calendar')!
    expect(gmail.env.GMAIL_OAUTH_PATH).toBe(calendar.env.GOOGLE_OAUTH_CREDENTIALS)
    expect(gmail.env.GMAIL_CREDENTIALS_PATH).not.toBe(calendar.env.GOOGLE_CALENDAR_MCP_TOKEN_PATH)
  })

  it("the child env never carries our own process secrets (LLM and tracing keys)", () => {
    const secrets = {
      GROQ_API_KEY: 'super-secret-groq',
      GEMINI_API_KEY: 'super-secret-gemini',
      ANTHROPIC_API_KEY: 'super-secret-anthropic',
      ANTHROPIC_AUTH_TOKEN: 'super-secret-anthropic-token',
      LANGFUSE_PUBLIC_KEY: 'super-secret-lf-public',
      LANGFUSE_SECRET_KEY: 'super-secret-lf-secret',
      LANGFUSE_BASE_URL: 'https://cloud.langfuse.example',
    }
    const env = fakeEnv({ ...secrets, PATH: process.env.PATH ?? '' })
    for (const [name, value] of Object.entries(secrets)) vi.stubEnv(name, value)
    try {
      for (const spec of buildServerSpecs(env, REPO_ROOT)) {
        for (const name of Object.keys(secrets)) expect(spec.env[name]).toBeUndefined()
        expect(Object.values(spec.env).join('\n')).not.toContain('super-secret')
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

// --- no-send guarantee, checked against the public allowlist -------------

describe('the tool allowlist', () => {
  const FORBIDDEN = /send|forward|reply|delete|trash|spam|modify|filter|label|create|update|download|account|insert|import|patch|move/i

  it('contains no tool name that could plausibly send, write, or delete anything', () => {
    for (const name of [...GMAIL_ALLOWED_TOOLS, ...CALENDAR_ALLOWED_TOOLS]) {
      expect(name).not.toMatch(FORBIDDEN)
    }
  })

  it('specifically contains no "send" tool, anywhere', () => {
    const all = [...GMAIL_ALLOWED_TOOLS, ...CALENDAR_ALLOWED_TOOLS]
    expect(all.some((n) => n.toLowerCase().includes('send'))).toBe(false)
  })
})

// --- connectWorkspace: fake MCP servers over InMemoryTransport -----------

type FakeToolDef = { name: string; description?: string; isError?: boolean; textParts?: string[] }

type FakeServerHandle = {
  transport: Transport // the client-facing end
  closed: boolean
}

function makeFakeServer(tools: FakeToolDef[], calls: Array<{ name: string; args: unknown }>): FakeServerHandle {
  const server = new Server({ name: 'fake-mcp', version: '0.0.0' }, { capabilities: { tools: {} } })

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      description: t.description ?? `fake ${t.name}`,
      inputSchema: { type: 'object' as const, properties: {} },
    })),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const def = tools.find((t) => t.name === request.params.name)
    calls.push({ name: request.params.name, args: request.params.arguments })
    const textParts = def?.textParts ?? [`ok: ${request.params.name}`]
    return {
      content: textParts.map((text) => ({ type: 'text' as const, text })),
      isError: def?.isError ?? false,
    }
  })

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const handle: FakeServerHandle = { transport: clientSide, closed: false }
  clientSide.onclose = () => {
    handle.closed = true
  }
  // Fire-and-forget: InMemoryTransport queues messages, so connecting the
  // server side slightly after the client side (as happens once
  // connectWorkspace calls client.connect()) is fine.
  void server.connect(serverSide)
  return handle
}

function setupFakes(gmailTools: FakeToolDef[], calendarTools: FakeToolDef[]) {
  const gmailCalls: Array<{ name: string; args: unknown }> = []
  const calendarCalls: Array<{ name: string; args: unknown }> = []
  const handles: Record<ServerId, FakeServerHandle> = {
    gmail: makeFakeServer(gmailTools, gmailCalls),
    calendar: makeFakeServer(calendarTools, calendarCalls),
  }
  return {
    transportFactory: (spec: ServerSpec) => handles[spec.id].transport,
    handles,
    gmailCalls,
    calendarCalls,
  }
}

const DEFAULT_GMAIL_TOOLS: FakeToolDef[] = [
  ...GMAIL_ALLOWED_TOOLS.map((name) => ({ name })),
  { name: 'send_email' },
  { name: 'send_draft' },
  { name: 'delete_email' },
]

const DEFAULT_CALENDAR_TOOLS: FakeToolDef[] = [...CALENDAR_ALLOWED_TOOLS.map((name) => ({ name })), { name: 'create-event' }]

describe('connectWorkspace', () => {
  it('listTools() returns only the allowlisted tools; listAllTools() returns everything advertised', async () => {
    const { transportFactory } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      const allowed = (await ws.listTools()).map((t) => t.name).sort()
      expect(allowed).toEqual([...GMAIL_ALLOWED_TOOLS, ...CALENDAR_ALLOWED_TOOLS].sort())

      const all = (await ws.listAllTools()).map((t) => t.name).sort()
      expect(all).toEqual(
        [...GMAIL_ALLOWED_TOOLS, 'send_email', 'send_draft', 'delete_email', ...CALENDAR_ALLOWED_TOOLS, 'create-event'].sort(),
      )
    } finally {
      await ws.close()
    }
  })

  it('callTool() reaches the fake server for an allowlisted tool and passes args through', async () => {
    const { transportFactory, gmailCalls } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      const result = await ws.callTool('search_emails', { query: 'review', maxResults: 5 })
      expect(result.isError).toBe(false)
      expect(result.text).toBe('ok: search_emails')
      expect(gmailCalls).toEqual([{ name: 'search_emails', args: { query: 'review', maxResults: 5 } }])
    } finally {
      await ws.close()
    }
  })

  it('refuses a non-allowlisted tool before it ever reaches the server — the no-send guarantee', async () => {
    const { transportFactory, gmailCalls, calendarCalls } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      await expect(ws.callTool('send_email', { to: 'sarah@lantern.example', body: 'hi' })).rejects.toThrow(/not an allowlisted tool/)
      await expect(ws.callTool('create-event', { summary: 'HACKED' })).rejects.toThrow(/not an allowlisted tool/)
      expect(gmailCalls).toEqual([])
      expect(calendarCalls).toEqual([])
    } finally {
      await ws.close()
    }
  })

  it('normalizes an isError tool result instead of throwing', async () => {
    const gmailTools = [{ name: 'search_emails' }, { name: 'read_email', isError: true, textParts: ['message not found'] }]
    const { transportFactory } = setupFakes(gmailTools, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      const result = await ws.callTool('read_email', { messageId: 'does-not-exist' })
      expect(result.isError).toBe(true)
      expect(result.text).toBe('message not found')
    } finally {
      await ws.close()
    }
  })

  it('joins multiple text parts from one result', async () => {
    const gmailTools = [{ name: 'search_emails', textParts: ['part one', 'part two'] }, { name: 'read_email' }]
    const { transportFactory } = setupFakes(gmailTools, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      const result = await ws.callTool('search_emails', { query: 'x' })
      expect(result.text).toBe('part one\npart two')
    } finally {
      await ws.close()
    }
  })

  it('rejects at connect time if an allowlisted tool is missing from what the server advertises', async () => {
    const gmailTools = [{ name: 'search_emails' }] // read_email missing
    const { transportFactory } = setupFakes(gmailTools, DEFAULT_CALENDAR_TOOLS)
    await expect(connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })).rejects.toThrow(
      /expected tool "read_email" was not advertised/,
    )
  })

  it('rejects at connect time if two servers advertise the same tool name', async () => {
    const gmailTools = [...DEFAULT_GMAIL_TOOLS, { name: 'list-events' }] // collides with calendar's
    const { transportFactory } = setupFakes(gmailTools, DEFAULT_CALENDAR_TOOLS)
    await expect(connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })).rejects.toThrow(/advertised by both/)
  })

  it('closes a server that did connect if a sibling server fails to connect', async () => {
    const { handles } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const transportFactory = (spec: ServerSpec): Transport => {
      if (spec.id === 'calendar') {
        throw new Error('simulated spawn failure')
      }
      return handles[spec.id].transport
    }
    await expect(connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })).rejects.toThrow(/simulated spawn failure/)
    expect(handles.gmail.closed).toBe(true)
  })

  it('throws a clear "not running" error for a server whose connection died mid-session', async () => {
    const { transportFactory, handles } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      await handles.gmail.transport.close()
      await expect(ws.callTool('search_emails', { query: 'x' })).rejects.toThrow(/gmail MCP server is not running/)
    } finally {
      await ws.close()
    }
  })

  it('close() is idempotent', async () => {
    const { transportFactory } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    await ws.close()
    await expect(ws.close()).resolves.toBeUndefined()
  })

  it('serverInfo() reports the handshake name/version per connected server', async () => {
    const { transportFactory } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      const info = ws.serverInfo()
      expect(info.map((i) => i.id).sort()).toEqual(['calendar', 'gmail'])
      for (const i of info) {
        expect(i.name).toBe('fake-mcp')
        expect(i.version).toBe('0.0.0')
        // The in-memory test transport has no child process, unlike the real
        // StdioClientTransport this duck-types against in production.
        expect(i.pid).toBeNull()
      }
    } finally {
      await ws.close()
    }
  })

  it('connecting to a single named server skips the other entirely', async () => {
    const { transportFactory, calendarCalls } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory, servers: ['gmail'] })
    try {
      const names = (await ws.listTools()).map((t) => t.name)
      expect(names).toEqual([...GMAIL_ALLOWED_TOOLS])
      await expect(ws.callTool('list-events', { calendarId: 'primary', timeMin: '', timeMax: '' })).rejects.toThrow()
      expect(calendarCalls).toEqual([])
    } finally {
      await ws.close()
    }
  })
})

describe('write tools', () => {
  const draftArgs = { to: ['sarah@lantern.example'], subject: 'Re: review', body: 'draft body' }

  it('the only write tool in the whole allowlist is draft_email', () => {
    expect([...GMAIL_WRITE_TOOLS]).toEqual(['draft_email'])
    expect([...GMAIL_ALLOWED_TOOLS].sort()).toEqual([...GMAIL_READ_TOOLS, ...GMAIL_WRITE_TOOLS].sort())
    expect(CALENDAR_ALLOWED_TOOLS.some((n) => /create|update|delete|insert|quick/i.test(n))).toBe(false)
  })

  it('callTool() refuses a write tool even though it is allowlisted — writes go through the gate', async () => {
    const { transportFactory, gmailCalls } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      await expect(ws.callTool('draft_email', draftArgs)).rejects.toThrow(/write tool.*confirmation gate/)
      expect(gmailCalls).toEqual([])
    } finally {
      await ws.close()
    }
  })

  it('callWriteTool() reaches the server for draft_email and passes args through', async () => {
    const { transportFactory, gmailCalls } = setupFakes(DEFAULT_GMAIL_TOOLS, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      const result = await ws.callWriteTool('draft_email', draftArgs)
      expect(result.isError).toBe(false)
      expect(gmailCalls).toEqual([{ name: 'draft_email', args: draftArgs }])
    } finally {
      await ws.close()
    }
  })

  // Every send-capable or otherwise non-allowlisted name the real gmail-mcp
  // advertised under the gmail.readonly + gmail.compose grant (live smoke
  // test), plus names it advertises under broader grants.
  const REAL_NON_ALLOWLISTED_GMAIL = [
    'send_email', 'send_draft', 'reply_all', 'reply_to_email', 'forward_email', 'pair_recipient',
    'list_drafts', 'get_draft', 'update_draft', 'delete_draft', 'download_email', 'download_attachment',
    'download_all_attachments', 'get_thread', 'list_inbox_threads', 'get_inbox_with_threads', 'list_email_labels',
  ]

  it.each([...REAL_NON_ALLOWLISTED_GMAIL, 'create-event', 'manage-accounts', 'search_emails'])(
    'callWriteTool() refuses %s without reaching any server',
    async (name) => {
      const { transportFactory, gmailCalls, calendarCalls } = setupFakes(
        [...DEFAULT_GMAIL_TOOLS, ...REAL_NON_ALLOWLISTED_GMAIL.map((n) => ({ name: n }))].filter((t, i, all) => all.findIndex((x) => x.name === t.name) === i),
        DEFAULT_CALENDAR_TOOLS,
      )
      const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
      try {
        await expect(ws.callWriteTool(name, {})).rejects.toThrow(/not an allowlisted write tool/)
        if (name !== 'search_emails') await expect(ws.callTool(name, {})).rejects.toThrow(/not an allowlisted tool/)
        expect(gmailCalls).toEqual([])
        expect(calendarCalls).toEqual([])
      } finally {
        await ws.close()
      }
    },
  )

  it('connects without draft_email when the grant lacks gmail.compose, and then refuses to draft', async () => {
    const readOnlyGmail = GMAIL_READ_TOOLS.map((name) => ({ name }))
    const { transportFactory, gmailCalls } = setupFakes(readOnlyGmail, DEFAULT_CALENDAR_TOOLS)
    const ws = await connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })
    try {
      const names = (await ws.listTools()).map((t) => t.name)
      expect(names).not.toContain('draft_email')
      await expect(ws.callWriteTool('draft_email', draftArgs)).rejects.toThrow(/not available.*gmail\.compose/)
      expect(gmailCalls).toEqual([])
    } finally {
      await ws.close()
    }
  })

  it('still fails at connect when a required read tool is missing', async () => {
    const { transportFactory } = setupFakes([{ name: 'draft_email' }], DEFAULT_CALENDAR_TOOLS)
    await expect(connectWorkspace({ env: fakeEnv(), repoRoot: REPO_ROOT, transportFactory })).rejects.toThrow(/expected tool "search_emails" was not advertised/)
  })

  it('callWriteTool is referenced in src/ only by workspace.ts and the confirmation gate', () => {
    const srcDir = path.join(import.meta.dirname, '..', 'src')
    const files = (readdirSync(srcDir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'))
    const users = files.filter((f) => readFileSync(path.join(srcDir, f), 'utf8').includes('callWriteTool')).map((f) => f.split(path.sep).join('/'))
    expect(users.sort()).toEqual(['mcp/workspace.ts', 'safety/confirm.ts'])
  })
})
