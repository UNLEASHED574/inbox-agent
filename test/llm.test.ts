import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { chat } from '../src/llm.js'
import { MalformedToolCallError, ModelRefusalError } from '../src/llm-errors.js'
import type { Message, Tool, Usage } from '../src/schemas.js'

const fetchMock = vi.fn()

const searchTool: Tool<any> = {
  name: 'search',
  description: 'Search things',
  parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
  input: z.object({ q: z.string() }),
  run: async () => 'x',
}

const conversation: Message[] = [
  { role: 'system', content: 'be brief' },
  { role: 'user', content: 'find a' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'search', args: { q: 'a' } }] },
  { role: 'tool', content: 'result', toolCallId: 'call_1' },
]

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init })
}

function sent(call = 0): { url: string; headers: Record<string, string>; body: any } {
  const [url, init] = fetchMock.mock.calls[call]
  return { url, headers: init.headers, body: JSON.parse(init.body) }
}

function completion(message: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return json({ model: 'served-model', choices: [{ message: { role: 'assistant', ...message } }], ...extra })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('OLLAMA_HOST', 'http://ollama.test')
  vi.stubEnv('OLLAMA_MODEL', 'llama3.1:8b')
  vi.stubEnv('GROQ_API_KEY', 'groq-key')
  vi.stubEnv('GROQ_MODEL', '')
  vi.stubEnv('GROQ_REASONING_EFFORT', '')
  vi.stubEnv('GEMINI_API_KEY', 'gemini-key')
  vi.stubEnv('GEMINI_MODEL', '')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('chat() with Ollama', () => {
  beforeEach(() => vi.stubEnv('LLM_PROVIDER', 'ollama'))

  it('sends num_ctx and object arguments, with no Authorization header', async () => {
    fetchMock.mockResolvedValueOnce(json({ model: 'llama3.1:8b', message: { role: 'assistant', content: 'hello' } }))

    const reply = await chat(conversation, [searchTool])

    const { url, headers, body } = sent()
    expect(url).toBe('http://ollama.test/api/chat')
    expect(headers).not.toHaveProperty('Authorization')
    expect(body.options.num_ctx).toBe(8192)
    expect(body.messages[2].tool_calls[0].function.arguments).toEqual({ q: 'a' })
    expect(reply).toEqual({ role: 'assistant', content: 'hello' })
  })

  it('reports usage from prompt_eval_count and eval_count', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ model: 'llama3.1:8b', message: { role: 'assistant', content: 'hi' }, prompt_eval_count: 29, eval_count: 3 }),
    )
    const usage: Usage[] = []

    await chat(conversation, undefined, { onUsage: (u) => usage.push(u) })

    expect(usage).toEqual([
      { model: 'llama3.1:8b', promptTokens: 29, completionTokens: 3, totalTokens: 32, contextWindow: 8192 },
    ])
  })

  it('reports no total when a count is missing', async () => {
    fetchMock.mockResolvedValueOnce(json({ message: { role: 'assistant', content: 'hi' }, eval_count: 3 }))
    const usage: Usage[] = []

    await chat(conversation, undefined, { onUsage: (u) => usage.push(u) })

    expect(usage[0].totalTokens).toBeUndefined()
  })

  it('asks Ollama to reject an over-long prompt instead of silently cutting it, at the top level', async () => {
    fetchMock.mockResolvedValueOnce(json({ model: 'llama3.1:8b', message: { role: 'assistant', content: 'hi' } }))

    await chat(conversation)

    expect(sent().body.truncate).toBe(false)
    expect(sent().body.options).not.toHaveProperty('truncate')
  })

  // The body below is what Ollama 0.34.0 returned for a 12,877-token prompt.
  const contextRejection = JSON.stringify({
    error:
      '{"error":{"code":400,"message":"request (12877 tokens) exceeds the available context size (8192 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":12877,"n_ctx":8192}}',
  })

  it('turns the context-size rejection into a clear error that names the real prompt size', async () => {
    fetchMock.mockResolvedValueOnce(new Response(contextRejection, { status: 400 }))

    await expect(chat(conversation)).rejects.toThrow(
      "llm: the prompt is 12877 tokens but Ollama's context holds 8192 — rejected rather than silently cut",
    )
  })

  it('still gives a clear error when the rejection carries no token count', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"error":"exceed_context_size_error"}', { status: 400 }))

    await expect(chat(conversation)).rejects.toThrow(/prompt is longer than Ollama's context holds 8192/)
  })

  it('leaves any other Ollama failure as a plain failure with its body', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"error":"model not found"}', { status: 404 }))

    await expect(chat(conversation)).rejects.toThrow('llm: Ollama chat failed (404): {"error":"model not found"}')
  })
})

describe.each([
  { provider: 'groq', url: 'https://api.groq.com/openai/v1/chat/completions', key: 'groq-key', defaultModel: 'openai/gpt-oss-120b' },
  {
    provider: 'gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    key: 'gemini-key',
    defaultModel: 'gemini-3.8-flash',
  },
])('chat() with $provider', ({ provider, url, key, defaultModel }) => {
  beforeEach(() => vi.stubEnv('LLM_PROVIDER', provider))

  it('posts to the provider endpoint with its key and default model', async () => {
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation, [searchTool])

    const request = sent()
    expect(request.url).toBe(url)
    expect(request.headers.Authorization).toBe(`Bearer ${key}`)
    expect(request.body.model).toBe(defaultModel)
    expect(request.body).not.toHaveProperty('stream')
    expect(request.body).not.toHaveProperty('options')
  })

  it('serializes tool calls as OpenAI function calls with string arguments', async () => {
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation, [searchTool])

    const { messages } = sent().body
    expect(messages[0]).toEqual({ role: 'system', content: 'be brief' })
    expect(messages[2]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'search', arguments: '{"q":"a"}' } }],
    })
    expect(messages[3]).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'result' })
  })

  it('sends only our own function tools', async () => {
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation, [searchTool])

    const { body } = sent()
    expect(body.tools).toHaveLength(1)
    expect(body.tools.every((t: { type: string }) => t.type === 'function')).toBe(true)
    expect(JSON.stringify(body)).not.toMatch(/browser_search|code_interpreter|code_execution/)
  })

  it('reads string arguments into objects and a null content as an empty string', async () => {
    fetchMock.mockResolvedValueOnce(
      completion({ content: null, tool_calls: [{ id: 'abc', type: 'function', function: { name: 'search', arguments: '{"q":"b"}' } }] }),
    )

    const reply = await chat(conversation, [searchTool])

    expect(reply).toEqual({ role: 'assistant', content: '', toolCalls: [{ id: 'abc', name: 'search', args: { q: 'b' } }] })
  })

  it('gives a tool call without an id a stable fallback id', async () => {
    fetchMock.mockResolvedValueOnce(
      completion({ content: '', tool_calls: [{ function: { name: 'search', arguments: '{"q":"b"}' } }] }),
    )

    const reply = await chat(conversation, [searchTool])

    expect(reply.toolCalls?.[0].id).toBe('call_0')
  })

  it('reports usage and the model the provider says it served', async () => {
    fetchMock.mockResolvedValueOnce(
      completion({ content: 'ok' }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
    )
    const usage: Usage[] = []

    await chat(conversation, undefined, { onUsage: (u) => usage.push(u) })

    expect(usage).toEqual([{ model: 'served-model', promptTokens: 10, completionTokens: 5, totalTokens: 15 }])
  })

  it('sends no truncate field and reports no context window (both are Ollama-only)', async () => {
    fetchMock.mockResolvedValueOnce(
      completion({ content: 'ok' }, { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
    )
    const usage: Usage[] = []

    await chat(conversation, undefined, { onUsage: (u) => usage.push(u) })

    expect(sent().body).not.toHaveProperty('truncate')
    expect(usage[0]).not.toHaveProperty('contextWindow')
  })

  it('falls back to the default model when the model variable is blank', async () => {
    vi.stubEnv(provider === 'groq' ? 'GROQ_MODEL' : 'GEMINI_MODEL', '')
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation)

    expect(sent().body.model).toBe(defaultModel)
  })

  it('uses the configured model variable when it is set', async () => {
    vi.stubEnv(provider === 'groq' ? 'GROQ_MODEL' : 'GEMINI_MODEL', 'configured-model')
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation)

    expect(sent().body.model).toBe('configured-model')
  })

  it('lets opts.model override the configured model', async () => {
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation, undefined, { model: 'custom-model' })

    expect(sent().body.model).toBe('custom-model')
  })

  it('refuses to run without its API key, pointing at .env.example, and sends nothing', async () => {
    vi.stubEnv(provider === 'groq' ? 'GROQ_API_KEY' : 'GEMINI_API_KEY', '')

    await expect(chat(conversation)).rejects.toThrow(/_API_KEY is not set — see \.env\.example/)

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('retries a 429 once the retry-after has passed, then succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }))
      .mockResolvedValueOnce(completion({ content: 'ok' }))

    const reply = await chat(conversation)

    expect(reply.content).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('gives up after three 429s with a clear error', async () => {
    fetchMock.mockImplementation(async () => new Response('slow down', { status: 429, headers: { 'retry-after': '0' } }))

    await expect(chat(conversation)).rejects.toThrow(/rate limit still hit after 3 attempts \(429\): slow down/)

    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  const failure = (status: number) => new Response(`server says ${status}`, { status, headers: { 'retry-after': '0' } })

  it.each([500, 502, 503, 504])('retries a %i, then succeeds', async (status) => {
    fetchMock.mockResolvedValueOnce(failure(status)).mockResolvedValueOnce(completion({ content: 'ok' }))

    const reply = await chat(conversation)

    expect(reply.content).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('gives up after three 503s with a clear error', async () => {
    fetchMock.mockImplementation(async () => failure(503))

    await expect(chat(conversation)).rejects.toThrow(/still failing after 3 attempts \(503\): server says 503/)

    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it.each([400, 401, 404])('does not retry a %i', async (status) => {
    fetchMock.mockImplementation(async () => failure(status))

    await expect(chat(conversation)).rejects.toThrow(new RegExp(`chat failed \\(${status}\\)`))

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('treats a tool_use_failed 400 as a malformed tool call', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 'tool_use_failed', message: 'Failed to call a function' } }), { status: 400 }),
    )

    const failure = await chat(conversation).catch((e) => e)

    expect(failure).toBeInstanceOf(MalformedToolCallError)
    expect(failure.message).toContain('unparsable arguments')
  })

  it('does not treat any other 400 as a malformed tool call', async () => {
    fetchMock.mockResolvedValueOnce(new Response('bad request', { status: 400 }))

    const failure = await chat(conversation).catch((e) => e)

    expect(failure).not.toBeInstanceOf(MalformedToolCallError)
    expect(failure.message).toMatch(/chat failed \(400\): bad request/)
  })

  it('raises MalformedToolCallError when the model sends unparsable arguments', async () => {
    fetchMock.mockResolvedValueOnce(
      completion({ content: '', tool_calls: [{ id: 'x', function: { name: 'search', arguments: '{"q":' } }] }),
    )

    await expect(chat(conversation)).rejects.toBeInstanceOf(MalformedToolCallError)
  })

  it('fails clearly when the response has no message', async () => {
    fetchMock.mockResolvedValueOnce(json({ choices: [] }))

    await expect(chat(conversation)).rejects.toThrow(/returned no message/)
  })

  it('rejects a tool message without a toolCallId before sending anything', async () => {
    await expect(chat([{ role: 'tool', content: 'result' }])).rejects.toThrow(/needs a toolCallId/)

    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('Groq request quirks', () => {
  beforeEach(() => vi.stubEnv('LLM_PROVIDER', 'groq'))

  it('caps completion tokens and sets reasoning_effort for gpt-oss', async () => {
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation)

    expect(sent().body).toMatchObject({ max_completion_tokens: 4096, reasoning_effort: 'medium' })
  })

  it('takes reasoning_effort from GROQ_REASONING_EFFORT', async () => {
    vi.stubEnv('GROQ_REASONING_EFFORT', 'low')
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation)

    expect(sent().body.reasoning_effort).toBe('low')
  })

  it('omits reasoning_effort for a model that is not gpt-oss', async () => {
    vi.stubEnv('GROQ_MODEL', 'qwen/qwen3.8-27b')
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation)

    expect(sent().body.model).toBe('qwen/qwen3.8-27b')
    expect(sent().body).not.toHaveProperty('reasoning_effort')
  })
})

describe('output tokens, which providers count differently', () => {
  const usageFor = async (provider: string, counts: Record<string, number>): Promise<Usage> => {
    vi.stubEnv('LLM_PROVIDER', provider)
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }, { usage: counts }))
    const seen: Usage[] = []
    await chat(conversation, undefined, { onUsage: (u) => seen.push(u) })
    return seen[0]
  }

  // Gemini bills hidden thinking as output but reports it only in total_tokens.
  // The first three are real responses measured on 2026-12-15.
  it.each([
    { prompt: 56, completion: 16, total: 124, output: 68 },
    { prompt: 153, completion: 29, total: 217, output: 64 },
    { prompt: 5, completion: 1, total: 58, output: 53 },
  ])('Gemini: $prompt in + $completion visible, total $total → $output output tokens', async (c) => {
    const usage = await usageFor('gemini', { prompt_tokens: c.prompt, completion_tokens: c.completion, total_tokens: c.total })

    expect(usage.completionTokens).toBe(c.output)
    expect(usage.promptTokens).toBe(c.prompt)
    expect(usage.totalTokens).toBe(c.total)
  })

  it('Gemini: without a total, keeps the reported completion', async () => {
    const usage = await usageFor('gemini', { prompt_tokens: 10, completion_tokens: 5 })

    expect(usage.completionTokens).toBe(5)
  })

  it('Gemini: without a prompt count, keeps the reported completion', async () => {
    const usage = await usageFor('gemini', { completion_tokens: 5, total_tokens: 90 })

    expect(usage.completionTokens).toBe(5)
  })

  it('Gemini: never lowers the reported completion, even if the total looks too small', async () => {
    const usage = await usageFor('gemini', { prompt_tokens: 50, completion_tokens: 30, total_tokens: 60 })

    expect(usage.completionTokens).toBe(30)
  })

  // Groq's completion_tokens already includes reasoning (46 tokens for a one-line tool call), so it is used as is.
  it('Groq: uses completion_tokens as reported, whatever the total says', async () => {
    const usage = await usageFor('groq', { prompt_tokens: 20, completion_tokens: 46, total_tokens: 200 })

    expect(usage.completionTokens).toBe(46)
  })
})

describe('Gemini request quirks', () => {
  it('sends neither Groq-only parameter', async () => {
    vi.stubEnv('LLM_PROVIDER', 'gemini')
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(conversation)

    expect(sent().body).not.toHaveProperty('max_completion_tokens')
    expect(sent().body).not.toHaveProperty('reasoning_effort')
  })
})

describe('Gemini thought signatures', () => {
  const signature = { google: { thought_signature: 'sig-A' } }
  const wireCall = (id: string, extra?: unknown) => ({
    id,
    type: 'function',
    function: { name: 'search', arguments: '{"q":"a"}' },
    ...(extra !== undefined ? { extra_content: extra } : {}),
  })
  const signed: Message[] = [
    { role: 'user', content: 'find a' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        { id: 'call_1', name: 'search', args: { q: 'a' }, extraContent: signature },
        { id: 'call_2', name: 'search', args: { q: 'a' } },
      ],
    },
    { role: 'tool', content: 'r1', toolCallId: 'call_1' },
    { role: 'tool', content: 'r2', toolCallId: 'call_2' },
  ]

  beforeEach(() => vi.stubEnv('LLM_PROVIDER', 'gemini'))

  it('keeps a tool call\'s extra_content as extraContent', async () => {
    fetchMock.mockResolvedValueOnce(completion({ content: null, tool_calls: [wireCall('c1', signature)] }))

    const reply = await chat(conversation, [searchTool])

    expect(reply.toolCalls?.[0].extraContent).toEqual(signature)
  })

  it('leaves extraContent out when the call has no extra_content', async () => {
    fetchMock.mockResolvedValueOnce(completion({ content: null, tool_calls: [wireCall('c1')] }))

    const reply = await chat(conversation, [searchTool])

    expect(reply.toolCalls?.[0]).not.toHaveProperty('extraContent')
  })

  it('sends extra_content back on the call that carried it, and only there', async () => {
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(signed, [searchTool])

    const calls = sent().body.messages[1].tool_calls
    expect(calls[0].extra_content).toEqual(signature)
    expect(calls[1]).not.toHaveProperty('extra_content')
  })

  it('round-trips: a reply fed back into the next request carries the same signature', async () => {
    fetchMock.mockResolvedValueOnce(completion({ content: null, tool_calls: [wireCall('c1', signature)] }))
    const reply = await chat([{ role: 'user', content: 'find a' }], [searchTool])

    fetchMock.mockResolvedValueOnce(completion({ content: 'done' }))
    await chat(
      [{ role: 'user', content: 'find a' }, reply, { role: 'tool', content: 'r', toolCallId: 'c1' }],
      [searchTool],
    )

    expect(sent(1).body.messages[1].tool_calls[0].extra_content).toEqual(signature)
  })

  it('never sends extra_content to Groq', async () => {
    vi.stubEnv('LLM_PROVIDER', 'groq')
    fetchMock.mockResolvedValueOnce(completion({ content: 'ok' }))

    await chat(signed, [searchTool])

    expect(JSON.stringify(sent().body)).not.toMatch(/extra_content|sig-A/)
  })

  it('never sends extra_content to Ollama', async () => {
    vi.stubEnv('LLM_PROVIDER', 'ollama')
    fetchMock.mockResolvedValueOnce(json({ model: 'llama3.1:8b', message: { role: 'assistant', content: 'ok' } }))

    await chat(signed, [searchTool])

    expect(JSON.stringify(sent().body)).not.toMatch(/extra_content|extraContent|sig-A/)
  })
})

describe('chat() with Anthropic', () => {
  const thinking = { type: 'thinking', thinking: '', signature: 'sig-T' }
  const toolUse = { type: 'tool_use', id: 'toolu_1', name: 'search', input: { q: 'a' } }

  function anthropicReply(
    content: unknown[],
    extra: { stop_reason?: string; stop_details?: unknown; usage?: Record<string, unknown> } = {},
  ) {
    return json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      content,
      stop_reason: extra.stop_reason ?? 'end_turn',
      stop_sequence: null,
      stop_details: extra.stop_details ?? null,
      usage: { input_tokens: 10, output_tokens: 5, ...extra.usage },
    })
  }

  function sentAnthropic(call = 0): { url: string; headers: Headers; body: any } {
    const [url, init] = fetchMock.mock.calls[call]
    return { url: String(url), headers: new Headers(init.headers), body: JSON.parse(String(init.body)) }
  }

  const errorReply = (status: number, type: string, message: string) =>
    json({ type: 'error', error: { type, message } }, { status })

  beforeEach(() => {
    vi.stubEnv('LLM_PROVIDER', 'anthropic')
    vi.stubEnv('ANTHROPIC_API_KEY', 'anthropic-key')
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://anthropic.test')
    vi.stubEnv('ANTHROPIC_MODEL', '')
    vi.stubEnv('ANTHROPIC_EFFORT', '')
  })

  it('posts to /v1/messages with the default model, adaptive thinking, medium effort and caching', async () => {
    fetchMock.mockResolvedValueOnce(anthropicReply([{ type: 'text', text: 'hi' }]))

    await chat(conversation, [searchTool])

    const { url, body } = sentAnthropic()
    expect(url).toBe('https://anthropic.test/v1/messages')
    expect(body.model).toBe('claude-haiku-5-5')
    expect(body.max_tokens).toBe(16000)
    expect(body.system).toBe('be brief')
    expect(body.thinking).toEqual({ type: 'adaptive' })
    expect(body.output_config).toEqual({ effort: 'medium' })
    expect(body.cache_control).toEqual({ type: 'ephemeral' })
    expect(body.tools).toEqual([
      { name: 'search', description: 'Search things', input_schema: searchTool.parameters },
    ])
  })

  it('never sends a sampling parameter', async () => {
    fetchMock.mockResolvedValueOnce(anthropicReply([{ type: 'text', text: 'hi' }]))

    await chat(conversation)

    for (const field of ['temperature', 'top_p', 'top_k']) expect(sentAnthropic().body).not.toHaveProperty(field)
  })

  it('refuses a temperature before sending anything', async () => {
    await expect(chat(conversation, undefined, { temperature: 0.2 })).rejects.toThrow(/reject temperature/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('takes the model and effort from the environment, and opts.model wins', async () => {
    vi.stubEnv('ANTHROPIC_MODEL', 'claude-sonnet-5-5')
    vi.stubEnv('ANTHROPIC_EFFORT', 'low')
    fetchMock.mockImplementation(async () => anthropicReply([{ type: 'text', text: 'hi' }]))

    await chat(conversation)
    await chat(conversation, undefined, { model: 'claude-opus-5-5' })

    expect(sentAnthropic(0).body.model).toBe('claude-sonnet-5-5')
    expect(sentAnthropic(0).body.output_config).toEqual({ effort: 'low' })
    expect(sentAnthropic(1).body.model).toBe('claude-opus-5-5')
  })

  it('rejects an effort the API does not have, before sending', async () => {
    vi.stubEnv('ANTHROPIC_EFFORT', 'ludicrous')

    await expect(chat(conversation)).rejects.toThrow(/ANTHROPIC_EFFORT "ludicrous"/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends tool calls as tool_use blocks and merges consecutive tool results into one user turn', async () => {
    fetchMock.mockResolvedValueOnce(anthropicReply([{ type: 'text', text: 'done' }]))

    await chat(
      [
        { role: 'user', content: 'find a' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'toolu_1', name: 'search', args: { q: 'a' } },
            { id: 'toolu_2', name: 'search', args: { q: 'b' } },
          ],
        },
        { role: 'tool', content: 'r1', toolCallId: 'toolu_1' },
        { role: 'tool', content: 'r2', toolCallId: 'toolu_2' },
      ],
      [searchTool],
    )

    const sentMessages = sentAnthropic().body.messages
    expect(sentMessages).toHaveLength(3)
    expect(sentMessages[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'tool_use', id: 'toolu_1', name: 'search', input: { q: 'a' } },
        { type: 'tool_use', id: 'toolu_2', name: 'search', input: { q: 'b' } },
      ],
    })
    expect(sentMessages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'toolu_1', content: 'r1' },
        { type: 'tool_result', tool_use_id: 'toolu_2', content: 'r2' },
      ],
    })
  })

  it('rejects a tool message without a toolCallId before sending anything', async () => {
    await expect(chat([{ role: 'user', content: 'x' }, { role: 'tool', content: 'r' }])).rejects.toThrow(
      /needs a toolCallId/,
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a system message that comes after the conversation has started', async () => {
    await expect(
      chat([{ role: 'user', content: 'x' }, { role: 'system', content: 'late' }]),
    ).rejects.toThrow(/system message can only come before/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads text and tool_use blocks, and keeps the raw blocks as providerContent', async () => {
    const content = [thinking, { type: 'text', text: 'looking' }, toolUse]
    fetchMock.mockResolvedValueOnce(anthropicReply(content, { stop_reason: 'tool_use' }))

    const reply = await chat(conversation, [searchTool])

    expect(reply.content).toBe('looking')
    expect(reply.toolCalls).toEqual([{ id: 'toolu_1', name: 'search', args: { q: 'a' } }])
    expect(reply.providerContent).toEqual(content)
  })

  it('replays providerContent unchanged, thinking block and signature included', async () => {
    const content = [thinking, toolUse]
    const history: Message[] = [
      { role: 'user', content: 'find a' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'toolu_1', name: 'search', args: { q: 'a' } }],
        providerContent: content,
      },
      { role: 'tool', content: 'r', toolCallId: 'toolu_1' },
    ]
    fetchMock.mockResolvedValueOnce(anthropicReply([{ type: 'text', text: 'done' }]))

    await chat(history, [searchTool])

    expect(sentAnthropic().body.messages[1]).toEqual({ role: 'assistant', content })
  })

  it('round-trips: a reply fed back into the next request carries the same thinking block', async () => {
    fetchMock.mockResolvedValueOnce(anthropicReply([thinking, toolUse], { stop_reason: 'tool_use' }))
    const reply = await chat([{ role: 'user', content: 'find a' }], [searchTool])

    fetchMock.mockResolvedValueOnce(anthropicReply([{ type: 'text', text: 'done' }]))
    await chat(
      [{ role: 'user', content: 'find a' }, reply, { role: 'tool', content: 'r', toolCallId: 'toolu_1' }],
      [searchTool],
    )

    expect(sentAnthropic(1).body.messages[1].content[0]).toEqual(thinking)
  })

  it('reports usage with cache reads and writes counted inside promptTokens', async () => {
    const usages: Usage[] = []
    fetchMock.mockResolvedValueOnce(
      anthropicReply([{ type: 'text', text: 'hi' }], {
        usage: {
          input_tokens: 20,
          output_tokens: 7,
          cache_read_input_tokens: 300,
          cache_creation_input_tokens: 40,
        },
      }),
    )

    await chat(conversation, undefined, { onUsage: (u) => usages.push(u) })

    expect(usages).toEqual([
      {
        model: 'claude-haiku-5-5',
        promptTokens: 360,
        completionTokens: 7,
        totalTokens: 367,
        cacheReadTokens: 300,
        cacheWriteTokens: 40,
      },
    ])
  })

  it('turns a refusal into a ModelRefusalError carrying its category, after reporting usage', async () => {
    const usages: Usage[] = []
    fetchMock.mockResolvedValueOnce(
      anthropicReply([], { stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber' } }),
    )

    const failure = await chat(conversation, undefined, { onUsage: (u) => usages.push(u) }).catch((e) => e)

    expect(failure).toBeInstanceOf(ModelRefusalError)
    expect(failure.category).toBe('cyber')
    expect(failure.message).toMatch(/declined the request \(cyber\)/)
    expect(usages).toHaveLength(1)
  })

  it('throws when the reply was cut off at max_tokens', async () => {
    fetchMock.mockResolvedValueOnce(anthropicReply([{ type: 'text', text: 'half' }], { stop_reason: 'max_tokens' }))

    await expect(chat(conversation)).rejects.toThrow(/stopped before finishing \(max_tokens\)/)
  })

  it('maps an authentication failure to a message that says how to sign in', async () => {
    fetchMock.mockResolvedValueOnce(errorReply(401, 'authentication_error', 'invalid x-api-key'))

    await expect(chat(conversation)).rejects.toThrow(/ant auth login.*ANTHROPIC_API_KEY/)
  })

  it('maps any other API error to an llm: error with its status', async () => {
    fetchMock.mockResolvedValueOnce(errorReply(400, 'invalid_request_error', 'bad field'))

    await expect(chat(conversation)).rejects.toThrow(/llm: Anthropic chat failed \(400\)/)
  })

  it('keeps providerContent out of every other provider\'s request', async () => {
    const history: Message[] = [
      { role: 'user', content: 'find a' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'call_1', name: 'search', args: { q: 'a' } }],
        providerContent: [thinking],
      },
      { role: 'tool', content: 'r', toolCallId: 'call_1' },
    ]

    for (const provider of ['ollama', 'groq', 'gemini']) {
      fetchMock.mockReset()
      vi.stubEnv('LLM_PROVIDER', provider)
      fetchMock.mockResolvedValueOnce(
        provider === 'ollama'
          ? json({ model: 'llama3.1:8b', message: { role: 'assistant', content: 'ok' } })
          : completion({ content: 'ok' }),
      )

      await chat(history, [searchTool])

      expect(JSON.stringify(sent().body)).not.toMatch(/providerContent|sig-T/)
    }
  })
})

describe('chat() provider selection', () => {
  it('rejects an unknown LLM_PROVIDER', async () => {
    vi.stubEnv('LLM_PROVIDER', 'openai')

    await expect(chat(conversation)).rejects.toThrow(/unknown LLM_PROVIDER "openai"/)
  })
})
