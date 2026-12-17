// `pnpm eval retrieval`: indexes the notes at three chunk sizes, each in its own Chroma
// collection, and scores search() on the questions in retrieval.jsonl. No model writes
// an answer. Needs Chroma and Ollama.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { ingest } from '../src/rag/ingest.js'
import { search } from '../src/rag/retrieve.js'
import { RetrievalEvalCase } from '../src/schemas.js'
import { aggregate, scoreQuestion, type AggregateScore } from './score.js'

const CHUNK_SIZES = [300, 400, 800] as const
const OVERLAP_TOKENS = 50
const K = 5
const CASES_PATH = path.resolve(process.cwd(), 'evals/retrieval.jsonl')
const RESULTS_DIR = path.resolve(process.cwd(), 'evals/results')

// Reported on its own because averages hide it: the corpus's known hard case, where the
// current pagination decision can fall outside the top 5.
const WATCH_QUESTION = 'How are we paginating the v2 API?'

export function parseEvalCaseLine(line: string, lineNumber: number): RetrievalEvalCase {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch (e) {
    throw new Error(`evals/retrieval.jsonl:${lineNumber}: invalid JSON: ${String(e)}`)
  }
  const result = RetrievalEvalCase.safeParse(raw)
  if (!result.success) {
    throw new Error(`evals/retrieval.jsonl:${lineNumber}: invalid eval case: ${result.error.message}`)
  }
  return result.data
}

async function loadEvalCases(): Promise<RetrievalEvalCase[]> {
  const raw = await readFile(CASES_PATH, 'utf8')
  return raw
    .split('\n')
    .map((line, i) => ({ line, lineNumber: i + 1 }))
    .filter(({ line }) => line.trim() !== '')
    .map(({ line, lineNumber }) => parseEvalCaseLine(line, lineNumber))
}

// Programmatically derived from chunkTokens, never passed independently —
// ingest()'s incremental-skip logic hashes only raw file bytes, not chunking
// parameters, so reusing a collection name across two chunkTokens values
// would make the second ingest see "unchanged" and silently keep chunks from
// the wrong size.
function collectionNameFor(chunkTokens: number): string {
  return `notes_eval_${chunkTokens}`
}

export async function runRetrievalEval(): Promise<void> {
  const cases = await loadEvalCases()
  await mkdir(RESULTS_DIR, { recursive: true })

  const summary: Record<number, AggregateScore> = {}
  const watchResults: Record<number, { recallAt5: number | null; retrieved: string[] }> = {}

  for (const chunkTokens of CHUNK_SIZES) {
    const collectionName = collectionNameFor(chunkTokens)
    const report = await ingest({ chunkTokens, overlapTokens: OVERLAP_TOKENS, collectionName })
    console.log(
      `\n[chunkTokens=${chunkTokens}] ingest: ${report.filesScanned} scanned, ${report.ingested} ingested, ` +
        `${report.unchanged} unchanged, ${report.chunksWritten} chunks written`,
    )

    const perQuestion = []
    for (const c of cases) {
      const results = await search(c.question, { k: K, collectionName })
      const scores = scoreQuestion(c.expected_sources, results)
      const retrieved = results.map((r) => r.source)
      perQuestion.push({ question: c.question, expected: c.expected_sources, retrieved, ...scores })

      if (c.question === WATCH_QUESTION) {
        watchResults[chunkTokens] = { recallAt5: scores.recallAt5, retrieved }
      }
    }

    const resultsPath = path.join(RESULTS_DIR, `retrieval-${chunkTokens}.jsonl`)
    await writeFile(resultsPath, perQuestion.map((p) => JSON.stringify(p)).join('\n') + '\n', 'utf8')

    summary[chunkTokens] = aggregate(perQuestion)
  }

  console.log('\n=== Retrieval eval summary (recall over distinct sources) ===')
  console.log('chunkTokens  recall@3  recall@5  MRR     scored  excluded')
  for (const chunkTokens of CHUNK_SIZES) {
    const s = summary[chunkTokens]
    console.log(
      `${String(chunkTokens).padEnd(11)}  ${s.meanRecallAt3.toFixed(3)}     ${s.meanRecallAt5.toFixed(3)}     ` +
        `${s.mrr.toFixed(3)}   ${s.scoredCount}      ${s.excludedCount}`,
    )
  }

  console.log(`\n=== Hypothesis check: "${WATCH_QUESTION}" ===`)
  for (const chunkTokens of CHUNK_SIZES) {
    const w = watchResults[chunkTokens]
    console.log(`  chunkTokens=${chunkTokens}: recall@5=${w?.recallAt5 ?? 'n/a'}  retrieved=${JSON.stringify(w?.retrieved)}`)
  }
}
