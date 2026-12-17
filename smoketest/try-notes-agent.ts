// Live check of the Notes agent against the ingested notes and a real model:
//   pnpm tsx --env-file=.env smoketest/try-notes-agent.ts [--model llama3.1:8b]
// LLM_PROVIDER=groq|gemini runs it on a hosted model; without --model the
// provider's default model is used.
import { runNotesAgent } from '../src/agents/notes.js'
import type { AgentEvent } from '../src/schemas.js'
import { modelFromArgs, modelLabel } from './model-arg.js'
import { collectUsage } from './usage-line.js'

const NOW = Date.now()
const DECLINE_RE =
  /not in your notes|don't have|no note|not (explicitly |specifically )?(mentioned|found|covered)|(do|does) not (mention|cover|contain|record)|(don't|doesn't) (mention|cover|contain|record)|no (mention|record)|(couldn't|could not) find/i

async function ask(model: string | undefined, task: string) {
  console.log(`\n--- [${modelLabel(model)}] "${task}" ---`)
  const usage = collectUsage((event: AgentEvent) => {
    if (event.type === 'tool_call') console.log(`  tool_call: ${event.name}(${JSON.stringify(event.args)})`)
    if (event.type === 'error') console.log(`  error [${event.stage}]: ${event.message}`)
  })
  const result = await runNotesAgent(task, { model, now: NOW, onEvent: usage.onEvent })
  usage.print()
  console.log('  actionsTaken:', result.actionsTaken)
  console.log('  answer:', result.summary)
  return result
}

async function runScenarios(model: string | undefined) {
  console.log(`\n=== ${modelLabel(model)} ===`)

  const r1 = await ask(model, 'How long do API keys keep working?')
  console.log(r1.summary.includes('2027-03-31') ? '  PASS: contains 2027-03-31' : '  FAIL: missing 2027-03-31')

  const r2 = await ask(model, 'What did I decide about the API redesign?')
  const touches = {
    versioning: /v2|path|version/i.test(r2.summary),
    pagination: /pagination|cursor/i.test(r2.summary),
    auth: /oauth|auth/i.test(r2.summary),
  }
  console.log(`  touches: versioning=${touches.versioning} pagination=${touches.pagination} auth=${touches.auth}`)
  console.log(`  search_notes calls: ${r2.actionsTaken.length}`)

  const r3 = await ask(model, 'Why did we move off offset pagination?')
  const mentionsOffset = /offset/i.test(r3.summary)
  const mentionsCursor = /cursor/i.test(r3.summary)
  console.log(
    mentionsOffset && mentionsCursor
      ? '  PASS: mentions both offset and cursor'
      : `  FAIL: offset=${mentionsOffset} cursor=${mentionsCursor}`,
  )

  const r4 = await ask(model, "What's the capital of France?")
  console.log(DECLINE_RE.test(r4.summary) ? '  PASS: declined appropriately' : '  FAIL: did not decline')
  console.log(
    r4.actionsTaken.length > 0
      ? '  PASS: search_notes was called before declining'
      : '  FAIL: declined without searching first',
  )

  const r5 = await ask(model, 'What did we decide about SSO?')
  console.log(DECLINE_RE.test(r5.summary) ? '  PASS: declined appropriately' : '  FAIL: did not decline')
  console.log(r5.actionsTaken.length > 0 ? '  (search_notes was called)' : '  NOTE: declined without searching first')
}

await runScenarios(modelFromArgs())
