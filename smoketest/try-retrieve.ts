// Live check of search ranking on questions where the ranking boosts matter:
//   pnpm tsx --env-file=.env smoketest/try-retrieve.ts
// Needs Chroma, Ollama and ingested notes.

import { computeRecencyBoost, computeStatusBoost, search } from '../src/rag/retrieve.js'

const NOW = Date.now()

function printResults(label: string, query: string, results: Awaited<ReturnType<typeof search>>) {
  console.log(`\n=== ${label} ===`)
  console.log(`query: "${query}"`)
  results.forEach((r, i) => {
    console.log(
      `  #${i + 1} ${r.source}  status=${r.status}  distance=${r.distance.toFixed(4)}  score=${r.score.toFixed(4)}`,
    )
  })
}

function printBreakdown(label: string, results: Awaited<ReturnType<typeof search>>) {
  console.log(`\n[breakdown] ${label}`)
  console.log(
    'rank  source'.padEnd(46) + 'distance  similarity  statusBoost  recencyBoost  score',
  )
  results.forEach((r, i) => {
    const dateMs = Date.parse(`${r.date}T00:00:00.000Z`)
    const statusBoost = computeStatusBoost(r.status)
    const recencyBoost = computeRecencyBoost(dateMs, NOW)
    console.log(
      `#${i + 1}    ${r.source}`.padEnd(46) +
        `${r.distance.toFixed(4)}    ${r.similarity.toFixed(4)}      ${statusBoost.toFixed(4)}       ${recencyBoost.toFixed(4)}       ${r.score.toFixed(4)}`,
    )
  })
}

const JUNE = '2026-06-23-design-review-pagination.md'
const AUGUST = '2026-08-11-decision-pagination-cursor.md'

async function main() {
  // 1. A question about the current state should prefer the August decision over the
  // June one it replaced. Checked at k=5 (what a user sees) and at k=15, which shows the
  // order of the two notes even when other current notes fill the top 5.
  const pagination = await search('how are we paginating the v2 API?', { k: 5, now: NOW })
  printResults('1. current-state pagination question (k=5, default)', 'how are we paginating the v2 API?', pagination)
  printBreakdown('current-state pagination question (k=5)', pagination)

  const paginationWide = await search('how are we paginating the v2 API?', { k: 15, now: NOW })
  const augustRank = paginationWide.findIndex((r) => r.source === AUGUST)
  const juneRank = paginationWide.findIndex((r) => r.source === JUNE)
  console.log(`\n[pairwise check, k=15] August rank=#${augustRank + 1}  June rank=#${juneRank + 1}`)
  if (augustRank === -1 || juneRank === -1) {
    console.log('  FAIL: one of the two did not appear even at k=15')
  } else if (augustRank < juneRank) {
    console.log('  PASS: August (current) outranks June (superseded) pairwise')
  } else {
    console.log('  FAIL: June still outranks August')
  }
  const augustInTop5 = pagination.some((r) => r.source === AUGUST)
  console.log(
    augustInTop5
      ? '  (August is also in the default top-5)'
      : `  NOTE: August is NOT in the default top-5 — ${pagination.length} other current notes score higher there (see finding below)`,
  )

  // 2. The guard: historical question should still surface both notes.
  const historical = await search('why did we move off offset pagination?', { k: 3, now: NOW })
  printResults('2. historical pagination question', 'why did we move off offset pagination?', historical)
  const historicalSources = historical.map((r) => r.source)
  const hasBoth =
    historicalSources.includes('2026-06-23-design-review-pagination.md') &&
    historicalSources.includes('2026-08-11-decision-pagination-cursor.md')
  console.log(hasBoth ? '  PASS: both June and August in top 3' : '  FAIL: one of the two is missing from top 3')

  // 3. Distractor rejection: real rate-limit decision beats the job-queue note.
  const rateLimits = await search('what are the rate limits?', { k: 5, now: NOW })
  printResults('3. rate limits vs job-queue distractor', 'what are the rate limits?', rateLimits)
  console.log(
    rateLimits[0]?.source === '2026-08-18-decision-rate-limits.md'
      ? '  PASS: rate-limit decision ranks #1'
      : `  FAIL: expected rate-limit decision #1, got ${rateLimits[0]?.source}`,
  )

  // 4. Meridian distractor should not outrank real Atlas sources.
  const authQuery = await search('what auth method do we use for the v2 API?', { k: 5, now: NOW })
  printResults('4. auth query vs Meridian distractor', 'what auth method do we use for the v2 API?', authQuery)
  const meridianRank = authQuery.findIndex((r) => r.source === '2026-09-10-notes-meridian-api-integration.md')
  console.log(
    meridianRank === -1 ? '  PASS: Meridian distractor not in top 5' : `  NOTE: Meridian ranked #${meridianRank + 1}`,
  )

  // 5. GA-date recency case: no explicit status signal, must still prefer current.
  const ga = await search('when is GA?', { k: 5, now: NOW })
  printResults('5. GA date question', 'when is GA?', ga)
  console.log(
    ga[0]?.source === '2026-09-24-one-on-one-dev-priorities.md'
      ? '  PASS: September (current) GA answer ranks #1'
      : `  FAIL: expected September 1:1 #1, got ${ga[0]?.source}`,
  )
}

await main()
