// Live check of ingest against a running Chroma and Ollama:
//   pnpm tsx --env-file=.env smoketest/try-ingest.ts
// It edits and moves one note to test re-ingest, then puts it back.

import { readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { embed } from '../src/llm.js'
import { ingest } from '../src/rag/ingest.js'
import { getCollection } from '../src/rag/chroma.js'

const NOTES_DIR = path.resolve(process.cwd(), 'notes')
const CURSOR_NOTE = '2026-08-11-decision-pagination-cursor.md'

function report(label: string, r: Awaited<ReturnType<typeof ingest>>) {
  console.log(
    `\n[${label}] ${r.filesScanned} scanned, ${r.ingested} ingested, ${r.unchanged} unchanged, ` +
      `${r.removed} removed, ${r.chunksWritten} chunks written, ${r.embedCalls} embed calls`,
  )
}

async function main() {
  // 1. First run
  const first = await ingest()
  report('1. first run', first)
  console.log(`  expect: 25 scanned, 25 ingested, 0 unchanged`)

  // 2. Vector count and dimensions
  const collection = await getCollection()
  const count = await collection.count()
  console.log(`\n[2. vector check] collection.count() = ${count}`)

  const sample = await collection.get({ limit: 1, include: ['embeddings'] })
  const dims = sample.embeddings?.[0]?.length
  console.log(`  sample embedding dimensions = ${dims} (expect 768 for nomic-embed-text)`)

  // 3. Metadata check on the cursor-pagination note
  const cursorChunks = await collection.get({
    where: { source: CURSOR_NOTE },
    include: ['metadatas', 'documents'],
  })
  console.log(`\n[3. metadata check] ${CURSOR_NOTE} -> ${cursorChunks.ids.length} chunk(s)`)
  for (let i = 0; i < cursorChunks.ids.length; i++) {
    const meta = cursorChunks.metadatas[i] as Record<string, unknown>
    console.log(`  id=${cursorChunks.ids[i]}`)
    console.log(
      `    date=${meta.date} status=${meta.status} supersedes=${meta.supersedes} heading=${meta.heading}`,
    )
    console.log(`    document starts: ${String(cursorChunks.documents[i]).slice(0, 70)}...`)
  }

  // 4. Second run, unchanged — must make zero embed calls
  const second = await ingest()
  report('4. second run (unchanged)', second)
  console.log(`  expect: 0 ingested, 25 unchanged, 0 embed calls`)
  if (second.embedCalls !== 0 || second.ingested !== 0) {
    console.error('  FAIL: incremental skip did not hold')
  } else {
    console.log('  PASS')
  }

  // 5. Change one file, re-run — expect exactly 1 ingested
  const cursorPath = path.join(NOTES_DIR, CURSOR_NOTE)
  const original = await readFile(cursorPath, 'utf8')
  await writeFile(cursorPath, original + '\n<!-- smoke-test touch -->\n', 'utf8')
  const third = await ingest()
  report('5. after editing one file', third)
  console.log(`  expect: 1 ingested, 24 unchanged`)
  await writeFile(cursorPath, original, 'utf8')
  const fourth = await ingest()
  report('5b. after reverting the edit', fourth)
  console.log(`  expect: 1 ingested, 24 unchanged (content hash reverted, so it changed again)`)

  // 6. Move a note out, re-run, confirm deletion; move back, re-run, confirm restore
  const movedAsidePath = cursorPath + '.movedaside'
  await rename(cursorPath, movedAsidePath)
  const fifth = await ingest()
  report('6. after removing one file', fifth)
  console.log(`  expect: 24 scanned, 1 removed`)
  const afterRemoveCount = await collection.count()
  const stillThere = await collection.get({ where: { source: CURSOR_NOTE } })
  console.log(`  collection.count() = ${afterRemoveCount}, chunks for removed file = ${stillThere.ids.length} (expect 0)`)

  await rename(movedAsidePath, cursorPath)
  const sixth = await ingest()
  report('6b. after restoring the file', sixth)
  console.log(`  expect: 25 scanned, 1 ingested`)

  // 7. Semantic query sanity check
  const [queryVector] = await embed(['search_query: how are we paginating the v2 API?'])
  const results = await collection.query({ queryEmbeddings: [queryVector], nResults: 3 })
  console.log('\n[7. semantic query] "how are we paginating the v2 API?"')
  const ids = results.ids[0]
  const metas = results.metadatas[0] as (Record<string, unknown> | null)[]
  const dists = results.distances?.[0]
  ids.forEach((id, i) => {
    console.log(`  #${i + 1} ${id}  (source=${metas[i]?.source}, distance=${dists?.[i]?.toFixed(4)})`)
  })
  const topSource = metas[0]?.source
  if (topSource === CURSOR_NOTE) {
    console.log('  PASS: cursor-pagination decision note ranked #1')
  } else {
    console.log(`  NOTE: top result was ${topSource}, expected ${CURSOR_NOTE}`)
  }
}

await main()
