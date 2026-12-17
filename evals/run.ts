// `pnpm eval <set>`. Only the retrieval eval exists so far.

import { runRetrievalEval } from './retrieval-eval.js'

const [, , evalSet] = process.argv

switch (evalSet) {
  case 'retrieval':
    await runRetrievalEval()
    break
  case 'routing':
  case 'e2e':
  case 'injection':
    console.error(`eval: "${evalSet}" is not implemented yet (Milestone 6)`)
    process.exit(1)
    break
  default:
    console.error(`eval: unknown eval set "${evalSet}". Usage: pnpm eval <routing|retrieval|e2e|injection>`)
    process.exit(1)
}
