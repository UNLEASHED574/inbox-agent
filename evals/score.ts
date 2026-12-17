// recall@k and reciprocal rank for the retrieval eval, as pure functions.

import type { SearchResult } from '../src/schemas.js'

// Standard IR fractional recall: |expected ∩ retrieved| / |expected|.
// Degrades exactly to the single-source binary case (0 or 1) when
// |expected| = 1. null for a negative case (expected_sources: []) — there's
// nothing to recall, and retrieve.ts has no relevance threshold by design
// (it always returns its best-effort k results), so scoring that 0 would
// penalize a property the retriever was deliberately built not to have.
export function computeRecall(expected: string[], retrieved: string[]): number | null {
  if (expected.length === 0) return null
  const hits = expected.filter((source) => retrieved.includes(source)).length
  return hits / expected.length
}

// First-hit reciprocal rank: 1 / rank of the first retrieved source that's in
// expected, regardless of how many sources are expected in total. Standard
// convention for multi-relevant-item MRR — it measures "how fast do we reach
// a useful result," matching how the Notes agent actually behaves (a
// foothold from one hit can trigger a second, narrower search_notes call).
export function computeReciprocalRank(expected: string[], retrieved: string[]): number | null {
  if (expected.length === 0) return null
  const rank = retrieved.findIndex((source) => expected.includes(source))
  return rank === -1 ? 0 : 1 / (rank + 1)
}

export type QuestionScore = {
  recallAt3: number | null
  recallAt5: number | null
  reciprocalRank: number | null
}

// One search(query, {k: 5}) call's worth of results scores both k=3 and k=5
// — recall@3 is a prefix truncation of the same ranked list, never a second
// call.
export function scoreQuestion(expected: string[], results: SearchResult[]): QuestionScore {
  const sources = results.map((r) => r.source)
  return {
    recallAt3: computeRecall(expected, sources.slice(0, 3)),
    recallAt5: computeRecall(expected, sources.slice(0, 5)),
    reciprocalRank: computeReciprocalRank(expected, sources.slice(0, 5)),
  }
}

export type AggregateScore = {
  meanRecallAt3: number
  meanRecallAt5: number
  mrr: number
  scoredCount: number
  excludedCount: number
}

function mean(xs: number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length
}

function notNull(xs: (number | null)[]): number[] {
  return xs.filter((x): x is number => x !== null)
}

// Negative cases (recall/RR = null) are excluded from the averages, not
// scored 0 — see computeRecall's comment. excludedCount makes that visible
// rather than silently shrinking the denominator.
export function aggregate(scores: QuestionScore[]): AggregateScore {
  const scored3 = notNull(scores.map((s) => s.recallAt3))
  const scored5 = notNull(scores.map((s) => s.recallAt5))
  const scoredRR = notNull(scores.map((s) => s.reciprocalRank))
  return {
    meanRecallAt3: mean(scored3),
    meanRecallAt5: mean(scored5),
    mrr: mean(scoredRR),
    scoredCount: scored5.length,
    excludedCount: scores.length - scored5.length,
  }
}
