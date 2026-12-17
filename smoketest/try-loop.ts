// Live check of the agent loop with one dummy tool (getTime) on two Ollama models:
//   pnpm tsx --env-file=.env smoketest/try-loop.ts

import { z } from 'zod'
import { runAgent } from '../src/loop.js'
import type { AgentEvent, Tool } from '../src/schemas.js'
import { collectUsage } from './usage-line.js'

const getTime: Tool<{ tz?: string }> = {
  name: 'getTime',
  description: 'Get the current time in a given IANA timezone',

  parameters: {
    type: 'object',
    properties: {
      tz: {
        type: 'string',
        description: 'IANA timezone, e.g. UTC',
      },
    },
    required: [],
  },

  input: z.object({
    tz: z.string().optional(),
  }),

  run: async (args) => {
    return `The time is 14:32 ${args.tz ?? 'UTC'}.`
  },
}

async function run(model: string) {
  console.log(`\n=== ${model} ===`)

  const usage = collectUsage((event: AgentEvent) => {
    console.log('event:', event.type, JSON.stringify(event))
  })

  const answer = await runAgent(
    [
      {
        role: 'user',
        content: 'What time is it in UTC? Use the getTime tool.',
      },
    ],
    [getTime],
    {
      model,

      onEvent: usage.onEvent,
    },
  )

  usage.print()
  console.log('answer:', answer)
}

await run('llama3.2:3b')
await run('llama3.1:8b')