// The only code that talks to a model. chat() runs on Ollama, Claude, Gemini or Groq,
// picked by LLM_PROVIDER, and returns the same Message shape from each.
// embed() always uses Ollama.

import Anthropic from '@anthropic-ai/sdk'

import { MalformedToolCallError, ModelRefusalError } from './llm-errors.js'
import { Message, ToolCall, type Tool, type Usage } from './schemas.js'

export type ChatOptions = {
  model?: string
  temperature?: number
  signal?: AbortSignal
  onUsage?: (usage: Usage) => void
}

const DEFAULT_TIMEOUT_MS = 120_000

// Ollama's default of 4096 is too small for the agents; this is the size every
// local request is sent with, and the one the loop's context guard measures
// against (reported as usage.contextWindow).
const OLLAMA_NUM_CTX = 8192

function withTimeout(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(DEFAULT_TIMEOUT_MS)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

// Ollama's /api/chat wire shape: snake_case, tool_calls[].function.arguments as
// an object.
type WireMessage = {
  role: Message['role']
  content: string
  tool_calls?: { id: string; function: { name: string; arguments: unknown }; extra_content?: unknown }[]
  tool_call_id?: string
}

type WireTool = {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

function toWireMessages(messages: Message[]): WireMessage[] {
  return messages.map((m) => ({
    role: m.role,
    content: m.content,
    ...(m.toolCalls?.length
      ? {
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            function: { name: tc.name, arguments: tc.args },
          })),
        }
      : {}),
    ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
  }))
}

function toWireTools(tools: Tool[]): WireTool[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.parameters },
  }))
}

// Envelope validation only: id/name/args are well-formed. Whether `args`
// satisfies a specific tool's schema is loop.ts's job (Tool.input.parse).
function readToolCalls(raw: WireMessage['tool_calls']): ToolCall[] {
  if (!raw?.length) return []
  return raw.map((tc, i) => {
    const rawArgs = tc.function.arguments
    let args: unknown
    try {
      args = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : rawArgs
    } catch (e) {
      throw new MalformedToolCallError(
        `llm: tool call "${tc.function.name}" returned unparsable arguments: ${String(rawArgs)}`,
      )
    }
    return ToolCall.parse({
      id: tc.id || `call_${i}`,
      name: tc.function.name,
      args,
      ...(tc.extra_content !== undefined ? { extraContent: tc.extra_content } : {}),
    })
  })
}

function sumTokens(a?: number, b?: number): number | undefined {
  return a !== undefined && b !== undefined ? a + b : undefined
}

const OLLAMA_DEFAULT_HOST = 'http://localhost:11434'
const OLLAMA_DEFAULT_MODEL = 'llama3.2:3b'
const EMBED_DEFAULT_MODEL = 'nomic-embed-text'

async function chatOllama(
  messages: Message[],
  tools: Tool[] | undefined,
  opts: ChatOptions | undefined,
): Promise<Message> {
  const host = process.env.OLLAMA_HOST ?? OLLAMA_DEFAULT_HOST
  const model = opts?.model ?? process.env.OLLAMA_MODEL ?? OLLAMA_DEFAULT_MODEL

  const res = await fetch(`${host}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: withTimeout(opts?.signal),
    body: JSON.stringify({
      model,
      stream: false,
      // Without this Ollama silently cuts an over-long prompt (measured on
      // 0.34.0: a 12K-token prompt came back 200 with the front missing and a
      // prompt_eval_count of 4098), so the model answers from a fragment. Must
      // be top-level; inside options it is ignored.
      truncate: false,
      messages: toWireMessages(messages),
      ...(tools?.length ? { tools: toWireTools(tools) } : {}),
      options: {
        num_ctx: OLLAMA_NUM_CTX,
        ...(opts?.temperature !== undefined ? { temperature: opts.temperature } : {}),
      },
    }),
  })

  if (!res.ok) {
    const text = await res.text()
    if (res.status === 400 && text.includes('exceed_context_size_error')) {
      const tokens = /n_prompt_tokens\W+(\d+)/.exec(text)?.[1]
      throw new Error(
        `llm: the prompt ${tokens ? `is ${tokens} tokens but` : 'is longer than'} Ollama's context holds ${OLLAMA_NUM_CTX} — rejected rather than silently cut`,
      )
    }
    throw new Error(`llm: Ollama chat failed (${res.status}): ${text}`)
  }

  const body = (await res.json()) as {
    model?: string
    message: WireMessage
    prompt_eval_count?: number
    eval_count?: number
  }
  const toolCalls = readToolCalls(body.message.tool_calls)

  opts?.onUsage?.({
    model: body.model ?? model,
    promptTokens: body.prompt_eval_count,
    completionTokens: body.eval_count,
    totalTokens: sumTokens(body.prompt_eval_count, body.eval_count),
    contextWindow: OLLAMA_NUM_CTX,
  })

  return Message.parse({
    role: 'assistant',
    content: body.message.content ?? '',
    ...(toolCalls.length ? { toolCalls } : {}),
  })
}

// Hosted providers that speak OpenAI's /chat/completions. Only the fields that
// differ live in the table; adding a provider or changing a default model is
// configuration, not a new code path.
type OpenAICompatProvider = {
  name: string
  baseUrl: string
  keyVar: string
  modelVar: string
  defaultModel: string
  // Gemini 3 answers 400 unless each tool call comes back with the
  // extra_content (thought signature) it was given. Other providers never get it.
  echoToolCallExtras: boolean
  // Gemini bills hidden thinking as output but reports it only in total_tokens,
  // not in completion_tokens. Groq's completion_tokens already includes it.
  thinkingOnlyInTotal: boolean
  extraBody: (model: string, env: NodeJS.ProcessEnv) => Record<string, unknown>
}

const OPENAI_COMPAT_PROVIDERS: Record<'groq' | 'gemini', OpenAICompatProvider> = {
  groq: {
    name: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    keyVar: 'GROQ_API_KEY',
    modelVar: 'GROQ_MODEL',
    defaultModel: 'openai/gpt-oss-120b',
    echoToolCallExtras: false,
    thinkingOnlyInTotal: false,
    // Reasoning tokens count against max_completion_tokens, so it is set
    // explicitly; reasoning_effort only exists for the gpt-oss models.
    extraBody: (model, env) => ({
      max_completion_tokens: 4096,
      ...(model.startsWith('openai/gpt-oss')
        ? { reasoning_effort: env.GROQ_REASONING_EFFORT || 'medium' }
        : {}),
    }),
  },
  gemini: {
    name: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyVar: 'GEMINI_API_KEY',
    modelVar: 'GEMINI_MODEL',
    defaultModel: 'gemini-3.8-flash',
    echoToolCallExtras: true,
    thinkingOnlyInTotal: true,
    extraBody: () => ({}),
  },
}

type OpenAIWireMessage =
  | { role: 'system' | 'user'; content: string }
  | {
      role: 'assistant'
      content: string | null
      tool_calls?: {
        id: string
        type: 'function'
        function: { name: string; arguments: string }
        extra_content?: unknown
      }[]
    }
  | { role: 'tool'; tool_call_id: string; content: string }

// OpenAI's shape differs from Ollama's: tool_calls carry type: 'function',
// arguments is a JSON string, and tool results must name their tool_call_id.
function toOpenAIMessages(messages: Message[], echoExtras: boolean): OpenAIWireMessage[] {
  return messages.map((m): OpenAIWireMessage => {
    if (m.role === 'tool') {
      if (!m.toolCallId) throw new Error('llm: a tool message needs a toolCallId')
      return { role: 'tool', tool_call_id: m.toolCallId, content: m.content }
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.args) },
          ...(echoExtras && tc.extraContent !== undefined ? { extra_content: tc.extraContent } : {}),
        })),
      }
    }
    return { role: m.role, content: m.content }
  })
}

type OpenAIChatResponse = {
  model?: string
  choices?: { message?: { content?: string | null; tool_calls?: WireMessage['tool_calls'] } }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
}

const MAX_ATTEMPTS = 3
const MAX_RETRY_WAIT_MS = 30_000

function retryDelayMs(res: Response, attempt: number): number {
  const header = res.headers.get('retry-after')
  const seconds = header !== null && Number.isFinite(Number(header)) ? Number(header) : 2 * attempt
  return Math.min(Math.max(seconds, 0) * 1000, MAX_RETRY_WAIT_MS)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function chatOpenAICompat(
  provider: OpenAICompatProvider,
  messages: Message[],
  tools: Tool[] | undefined,
  opts: ChatOptions | undefined,
): Promise<Message> {
  const apiKey = process.env[provider.keyVar]
  if (!apiKey) {
    throw new Error(`llm: ${provider.keyVar} is not set — see .env.example`)
  }
  const model = opts?.model ?? (process.env[provider.modelVar] || provider.defaultModel)

  const payload = JSON.stringify({
    model,
    messages: toOpenAIMessages(messages, provider.echoToolCallExtras),
    // Only our own function tools are ever sent; a provider's built-in tools
    // (web search, code execution) are never requested.
    ...(tools?.length ? { tools: toWireTools(tools) } : {}),
    ...(opts?.temperature !== undefined ? { temperature: opts.temperature } : {}),
    ...provider.extraBody(model, process.env),
  })

  let res: Response
  for (let attempt = 1; ; attempt++) {
    res = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      signal: withTimeout(opts?.signal),
      body: payload,
    })
    // Rate limits and server-side failures are usually brief; any other status
    // would fail the same way again.
    const transient = res.status === 429 || res.status >= 500
    if (!transient || attempt === MAX_ATTEMPTS) break
    await res.text()
    await sleep(retryDelayMs(res, attempt))
  }

  if (!res.ok) {
    const text = await res.text()
    if (res.status === 400 && /tool_use_failed/.test(text)) {
      throw new MalformedToolCallError(
        `llm: ${provider.name} rejected a tool call as malformed (unparsable arguments): ${text.slice(0, 300)}`,
      )
    }
    const what =
      res.status === 429
        ? `rate limit still hit after ${MAX_ATTEMPTS} attempts`
        : res.status >= 500
          ? `still failing after ${MAX_ATTEMPTS} attempts`
          : 'chat failed'
    throw new Error(`llm: ${provider.name} ${what} (${res.status}): ${text}`)
  }

  const body = (await res.json()) as OpenAIChatResponse
  const message = body.choices?.[0]?.message
  if (!message) {
    throw new Error(`llm: ${provider.name} returned no message`)
  }
  const toolCalls = readToolCalls(message.tool_calls)

  const prompt = body.usage?.prompt_tokens
  const completion = body.usage?.completion_tokens
  const total = body.usage?.total_tokens
  opts?.onUsage?.({
    model: body.model ?? model,
    promptTokens: prompt,
    // Never lower than what the provider reported as completion.
    completionTokens:
      provider.thinkingOnlyInTotal && prompt !== undefined && total !== undefined
        ? Math.max(total - prompt, completion ?? 0)
        : completion,
    totalTokens: total,
  })

  return Message.parse({
    role: 'assistant',
    content: message.content ?? '',
    ...(toolCalls.length ? { toolCalls } : {}),
  })
}

const ANTHROPIC_DEFAULT_MODEL = 'claude-haiku-5-5'
const ANTHROPIC_MAX_TOKENS = 16_000
const ANTHROPIC_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
type AnthropicEffort = (typeof ANTHROPIC_EFFORTS)[number]

function readAnthropicEffort(env: NodeJS.ProcessEnv): AnthropicEffort {
  const raw = env.ANTHROPIC_EFFORT || 'medium'
  if (!(ANTHROPIC_EFFORTS as readonly string[]).includes(raw)) {
    throw new Error(`llm: ANTHROPIC_EFFORT "${raw}" is not one of ${ANTHROPIC_EFFORTS.join(', ')}`)
  }
  return raw as AnthropicEffort
}

// Anthropic's Messages API is not OpenAI-shaped: system is a top-level field,
// tool results are blocks inside a user turn, and an assistant turn that used
// thinking must be replayed with its raw content blocks unchanged.
function toAnthropicMessages(messages: Message[]): { system?: string; messages: Anthropic.MessageParam[] } {
  const system: string[] = []
  const out: Anthropic.MessageParam[] = []

  for (const m of messages) {
    if (m.role === 'system') {
      if (out.length) throw new Error('llm: a system message can only come before the conversation starts')
      system.push(m.content)
      continue
    }

    if (m.role === 'tool') {
      if (!m.toolCallId) throw new Error('llm: a tool message needs a toolCallId')
      const result: Anthropic.ToolResultBlockParam = {
        type: 'tool_result',
        tool_use_id: m.toolCallId,
        content: m.content,
      }
      const last = out.at(-1)
      if (last?.role === 'user' && Array.isArray(last.content) && last.content.every((b) => b.type === 'tool_result')) {
        last.content.push(result)
      } else {
        out.push({ role: 'user', content: [result] })
      }
      continue
    }

    if (m.role === 'assistant') {
      if (Array.isArray(m.providerContent)) {
        out.push({ role: 'assistant', content: m.providerContent as Anthropic.ContentBlockParam[] })
        continue
      }
      const blocks: Anthropic.ContentBlockParam[] = [
        ...(m.content ? [{ type: 'text' as const, text: m.content }] : []),
        ...(m.toolCalls ?? []).map((tc) => ({
          type: 'tool_use' as const,
          id: tc.id,
          name: tc.name,
          input: tc.args,
        })),
      ]
      if (blocks.length) out.push({ role: 'assistant', content: blocks })
      continue
    }

    out.push({ role: 'user', content: m.content })
  }

  return { ...(system.length ? { system: system.join('\n\n') } : {}), messages: out }
}

async function chatAnthropic(
  messages: Message[],
  tools: Tool[] | undefined,
  opts: ChatOptions | undefined,
): Promise<Message> {
  // Claude rejects any non-default sampling parameter, so a caller that sets
  // one is told before a request is spent.
  if (opts?.temperature !== undefined) {
    throw new Error('llm: Anthropic models reject temperature; leave it unset')
  }

  const model = opts?.model ?? (process.env.ANTHROPIC_MODEL || ANTHROPIC_DEFAULT_MODEL)
  const effort = readAnthropicEffort(process.env)
  const { system, messages: wireMessages } = toAnthropicMessages(messages)

  // No key argument: the client resolves ANTHROPIC_API_KEY or the `ant auth
  // login` profile itself. Built per call so it reads the current environment.
  const client = new Anthropic({ timeout: DEFAULT_TIMEOUT_MS, maxRetries: 2 })

  let res: Anthropic.Message
  try {
    res = await client.messages.create(
      {
        model,
        max_tokens: ANTHROPIC_MAX_TOKENS,
        messages: wireMessages,
        ...(system ? { system } : {}),
        thinking: { type: 'adaptive' },
        output_config: { effort },
        cache_control: { type: 'ephemeral' },
        // Only our own function tools are ever sent.
        ...(tools?.length
          ? {
              tools: tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.parameters as Anthropic.Tool['input_schema'],
              })),
            }
          : {}),
      },
      { signal: opts?.signal },
    )
  } catch (e) {
    if (e instanceof Anthropic.CredentialsError || e instanceof Anthropic.AuthenticationError) {
      throw new Error(
        `llm: Anthropic could not authenticate (${e.message}) — run \`ant auth login\`, or set ANTHROPIC_API_KEY`,
      )
    }
    if (e instanceof Anthropic.APIError) {
      throw new Error(`llm: Anthropic chat failed (${e.status ?? 'no status'}): ${e.message}`)
    }
    throw e
  }

  const cacheRead = res.usage.cache_read_input_tokens ?? 0
  const cacheWrite = res.usage.cache_creation_input_tokens ?? 0
  const promptTokens = res.usage.input_tokens + cacheRead + cacheWrite
  opts?.onUsage?.({
    model: res.model,
    promptTokens,
    completionTokens: res.usage.output_tokens,
    totalTokens: promptTokens + res.usage.output_tokens,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
  })

  if (res.stop_reason === 'refusal') {
    const category = res.stop_details?.category ?? null
    throw new ModelRefusalError(`llm: Claude declined the request (${category ?? 'no category'})`, category)
  }
  if (res.stop_reason === 'max_tokens' || res.stop_reason === 'model_context_window_exceeded') {
    throw new Error(`llm: Anthropic stopped before finishing (${res.stop_reason})`)
  }

  const toolCalls = res.content.flatMap((block) =>
    block.type === 'tool_use' ? [ToolCall.parse({ id: block.id, name: block.name, args: block.input })] : [],
  )
  const text = res.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')

  return Message.parse({
    role: 'assistant',
    content: text,
    ...(toolCalls.length ? { toolCalls } : {}),
    providerContent: res.content,
  })
}

export type ProviderInfo = {
  provider: string
  model: string
  // Where prompts are sent, and whether that is another machine.
  host: string
  hosted: boolean
  ollamaHost: string
  embedModel: string
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '[::1]', '::1'])

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname || url
  } catch {
    return url
  }
}

// What chat() and embed() will use, for a startup banner. Makes no request.
export function describeProvider(env: NodeJS.ProcessEnv = process.env): ProviderInfo {
  const provider = env.LLM_PROVIDER ?? 'ollama'
  const ollamaHost = env.OLLAMA_HOST ?? OLLAMA_DEFAULT_HOST
  const info = (model: string, url: string): ProviderInfo => {
    const host = hostnameOf(url)
    return { provider, model, host, hosted: !LOCAL_HOSTS.has(host), ollamaHost, embedModel: env.EMBED_MODEL ?? EMBED_DEFAULT_MODEL }
  }
  switch (provider) {
    case 'ollama':
      return info(env.OLLAMA_MODEL ?? OLLAMA_DEFAULT_MODEL, ollamaHost)
    case 'groq':
    case 'gemini': {
      const p = OPENAI_COMPAT_PROVIDERS[provider]
      return info(env[p.modelVar] || p.defaultModel, p.baseUrl)
    }
    case 'anthropic':
      return info(env.ANTHROPIC_MODEL || ANTHROPIC_DEFAULT_MODEL, env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com')
    default:
      throw new Error(`llm: unknown LLM_PROVIDER "${provider}"`)
  }
}

export async function chat(
  messages: Message[],
  tools?: Tool[],
  opts?: ChatOptions,
): Promise<Message> {
  const provider = process.env.LLM_PROVIDER ?? 'ollama'
  switch (provider) {
    case 'ollama':
      return chatOllama(messages, tools, opts)
    case 'groq':
    case 'gemini':
      return chatOpenAICompat(OPENAI_COMPAT_PROVIDERS[provider], messages, tools, opts)
    case 'anthropic':
      return chatAnthropic(messages, tools, opts)
    default:
      throw new Error(`llm: unknown LLM_PROVIDER "${provider}"`)
  }
}

export async function embed(texts: string[]): Promise<number[][]> {
  const host = process.env.OLLAMA_HOST ?? OLLAMA_DEFAULT_HOST
  const model = process.env.EMBED_MODEL ?? EMBED_DEFAULT_MODEL

  const res = await fetch(`${host}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: withTimeout(),
    body: JSON.stringify({ model, input: texts }),
  })

  if (!res.ok) {
    throw new Error(`llm: Ollama embed failed (${res.status}): ${await res.text()}`)
  }

  const body = (await res.json()) as { embeddings: number[][] }
  return body.embeddings
}
