// Live check of the Email agent against the test inbox and a real model:
//   pnpm tsx --env-file=.env smoketest/try-email-agent.ts [--model llama3.1:8b] [--confirm] ["your request"]
//
// Default mode is read-only: the confirmation gate's write function throws, so
// nothing can be created. With --confirm the gate is wired to the real Gmail
// server and, if the agent proposes a draft, YOU are asked to type "yes" at the
// terminal; only that exact answer saves a draft to the test account's Drafts
// folder. Nothing is ever sent — no send tool exists in this project.
import { createInterface } from 'node:readline/promises'

import { runEmailAgent } from '../src/agents/email.js'
import { connectWorkspace } from '../src/mcp/workspace.js'
import { createConfirmationGate } from '../src/safety/confirm.js'
import type { AgentEvent } from '../src/schemas.js'
import { modelFromArgs, modelLabel } from './model-arg.js'
import { collectUsage } from './usage-line.js'

const args = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const modelIdx = args.indexOf('--model')
const model = modelFromArgs(args)
const custom = args.filter((a, i) => !a.startsWith('--') && !(modelIdx >= 0 && i === modelIdx + 1))[0]
const confirmMode = flag('--confirm')

const DEFAULT_TASKS = ['Summarize my unread emails from this week.', 'Reply to Sarah about the v2 spec review and say Thursday afternoon works for me.']

async function main() {
  const ws = await connectWorkspace({ servers: ['gmail'] })
  const gate = createConfirmationGate({
    callWriteTool: confirmMode
      ? (name, a) => ws.callWriteTool(name, a)
      : async () => {
          throw new Error('smoke test: writes are disabled (run with --confirm to allow a human-approved draft)')
        },
  })

  const ask = async (task: string) => {
    console.log(`\n--- [${modelLabel(model)}] "${task}" ---`)
    const usage = collectUsage((e: AgentEvent) => {
      if (e.type === 'tool_call') console.log(`  tool_call: ${e.name}(${JSON.stringify(e.args).slice(0, 160)})`)
      if (e.type === 'error') console.log(`  error [${e.stage}]: ${e.message.slice(0, 200)}`)
    })
    const result = await runEmailAgent(task, {
      workspace: ws,
      gate: { proposeDraft: gate.proposeDraft },
      model,
      onEvent: usage.onEvent,
    })
    usage.print()
    console.log('  actionsTaken:', result.actionsTaken.length)
    console.log('  answer:', result.summary)
    return result
  }

  try {
    for (const task of custom ? [custom] : DEFAULT_TASKS) {
      const result = await ask(task)
      if (!result.proposal) continue

      // The prompt shows the gate's own copy of the proposal, never the model's wording.
      const proposal = gate.pending().find((p) => p.id === result.proposal!.id)!
      console.log('\n  ===== PROPOSED DRAFT (what will be saved if you confirm) =====')
      console.log(proposal.preview.replace(/^/gm, '  | '))
      console.log('  ===============================================================')
      if (!confirmMode) {
        console.log('  (read-only mode: not asking to confirm; re-run with --confirm to save it to Drafts)')
        continue
      }
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      const answer = (await rl.question('  Save this as a draft in Gmail? Type exactly "yes" to confirm: ')).trim()
      rl.close()
      const outcome = await gate.resolve(proposal.id, answer === 'yes' ? 'yes' : 'no')
      console.log(`  -> ${outcome.status}: ${outcome.message}`)
    }
  } finally {
    await ws.close()
  }
}

main().catch((e) => {
  console.error('FAILED:', e instanceof Error ? e.message : e)
  process.exit(1)
})
