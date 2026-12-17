// Live check of the Calendar agent against the test calendar and a real model:
//   pnpm tsx --env-file=.env smoketest/try-calendar-agent.ts [--model llama3.1:8b]
// Read-only by construction: the confirmation gate's write function throws,
// so even a confirmed proposal could not create anything here. LLM_PROVIDER
// selects the backend; without --model the provider's default model is used.
import { runCalendarAgent } from '../src/agents/calendar.js'
import { connectWorkspace } from '../src/mcp/workspace.js'
import { createConfirmationGate } from '../src/safety/confirm.js'
import type { AgentEvent } from '../src/schemas.js'
import { modelFromArgs, modelLabel } from './model-arg.js'
import { collectUsage } from './usage-line.js'

// A bare model name as the first argument also works.
const firstArg = process.argv[2]
const model = modelFromArgs() ?? (firstArg && !firstArg.startsWith('--') ? firstArg : undefined)

async function main() {
  const ws = await connectWorkspace({ servers: ['calendar'] })
  const gate = createConfirmationGate({
    callWriteTool: async () => {
      throw new Error('smoke test: writes are disabled')
    },
  })
  const ask = async (task: string) => {
    console.log(`\n--- [${modelLabel(model)}] "${task}" ---`)
    const usage = collectUsage((e: AgentEvent) => {
      if (e.type === 'tool_call') console.log(`  tool_call: ${e.name}(${JSON.stringify(e.args)})`)
      if (e.type === 'tool_result') console.log(`  tool_result: ${e.result.split('\n').slice(0, 4).join(' | ').slice(0, 220)}`)
      if (e.type === 'error') console.log(`  error [${e.stage}]: ${e.message.slice(0, 200)}`)
    })
    const result = await runCalendarAgent(task, {
      workspace: ws,
      gate: { proposeEvent: gate.proposeEvent },
      model,
      onEvent: usage.onEvent,
    })
    usage.print()
    console.log('  answer:', result.summary)
    if (result.proposal) console.log('  proposal:', result.proposal.id, result.proposal.kind, '\n' + result.proposal.preview.replace(/^/gm, '    '))
    return result
  }

  try {
    await ask('When am I free Thursday afternoon?')
    await ask("What's on my calendar next Wednesday?")
    await ask('Set up a 30 minute review with Sarah on Thursday at 2pm.')
    console.log('\nwrites attempted by the gate: none possible; pending proposals:', gate.pending().length)
  } finally {
    await ws.close()
  }
}

main().catch((e) => {
  console.error('FAILED:', e instanceof Error ? e.message : e)
  process.exit(1)
})
