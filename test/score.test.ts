import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { describe, expect, it } from 'vitest'
import type { SearchResult } from '../src/schemas.js'
import { aggregate, computeReciprocalRank, computeRecall, scoreQuestion, type QuestionScore } from '../evals/score.js'
import { parseEvalCaseLine } from '../evals/retrieval-eval.js'

function makeResults(sources: string[]): SearchResult[] {
  return sources.map((source, i) => ({
    id: `${source}#0`,
    text: 'body',
    source,
    heading: 'Heading',
    date: '2026-01-01',
    status: 'current',
    distance: 0.5 + i * 0.01,
    similarity: 0.5,
    score: 0.5,
  }))
}

// --- computeRecall -----------------------------------------------------

describe('computeRecall', () => {
  it('is the standard fractional formula for a multi-source case', () => {
    // A worked example.
    expect(computeRecall(['#8', '#13', '#14'], ['#13', '#14', '#6', '#9', '#1'])).toBeCloseTo(2 / 3, 10)
  })

  it('degrades to binary 1/0 for a single-source case', () => {
    expect(computeRecall(['#13'], ['#13', '#6'])).toBe(1)
    expect(computeRecall(['#13'], ['#6', '#9'])).toBe(0)
  })

  it('is 1 when every expected source is found, regardless of order', () => {
    expect(computeRecall(['#4', '#14'], ['#14', '#9', '#4'])).toBe(1)
  })

  it('is null for a negative case (nothing to recall)', () => {
    expect(computeRecall([], ['#1', '#2'])).toBeNull()
  })
})

// --- computeReciprocalRank -----------------------------------------------

describe('computeReciprocalRank', () => {
  it('is 1 / rank of the first hit, regardless of how many sources are expected', () => {
    expect(computeReciprocalRank(['#8', '#13', '#14'], ['#6', '#13', '#14'])).toBeCloseTo(1 / 2, 10)
  })

  it('is 1 when the first result is already a hit', () => {
    expect(computeReciprocalRank(['#13'], ['#13', '#6'])).toBe(1)
  })

  it('is 0 when no expected source appears at all', () => {
    expect(computeReciprocalRank(['#13'], ['#6', '#9'])).toBe(0)
  })

  it('is null for a negative case', () => {
    expect(computeReciprocalRank([], ['#1'])).toBeNull()
  })
})

// --- aggregate -----------------------------------------------------------

describe('aggregate', () => {
  it('averages only non-null scores and reports how many were excluded', () => {
    const scores: QuestionScore[] = [
      { recallAt3: 1, recallAt5: 1, reciprocalRank: 1 },
      { recallAt3: 0, recallAt5: 0.5, reciprocalRank: 0.5 },
      { recallAt3: null, recallAt5: null, reciprocalRank: null }, // negative case
    ]
    const result = aggregate(scores)
    expect(result.meanRecallAt3).toBeCloseTo((1 + 0) / 2, 10)
    expect(result.meanRecallAt5).toBeCloseTo((1 + 0.5) / 2, 10)
    expect(result.mrr).toBeCloseTo((1 + 0.5) / 2, 10)
    expect(result.scoredCount).toBe(2)
    expect(result.excludedCount).toBe(1)
  })

  it('handles an all-negative-case list without dividing by zero', () => {
    const result = aggregate([{ recallAt3: null, recallAt5: null, reciprocalRank: null }])
    expect(result.meanRecallAt3).toBe(0)
    expect(result.scoredCount).toBe(0)
    expect(result.excludedCount).toBe(1)
  })
})

// --- scoreQuestion end-to-end with realistic SearchResult objects -----------

describe('scoreQuestion (via computeRecall/computeReciprocalRank on SearchResult sources)', () => {
  it('derives recall@3 as a prefix of the recall@5 candidate list', () => {
    const results = makeResults(['a.md', 'b.md', 'c.md', 'd.md', 'e.md'])
    const scores = scoreQuestion(['d.md'], results)
    expect(scores.recallAt3).toBe(0) // d.md is 4th, not in the first 3
    expect(scores.recallAt5).toBe(1) // but is in the first 5
  })
})

// --- parseEvalCaseLine -----------------------------------------------------

describe('parseEvalCaseLine', () => {
  it('parses a valid line', () => {
    const line = '{"question": "What are the rate limits?", "expected_sources": ["a.md"]}'
    expect(parseEvalCaseLine(line, 1)).toEqual({ question: 'What are the rate limits?', expected_sources: ['a.md'] })
  })

  it('accepts an empty expected_sources array (negative case)', () => {
    const line = '{"question": "Capital of France?", "expected_sources": []}'
    expect(parseEvalCaseLine(line, 1).expected_sources).toEqual([])
  })

  it('throws with the line number on invalid JSON', () => {
    expect(() => parseEvalCaseLine('{not json', 7)).toThrow(/retrieval\.jsonl:7/)
  })

  it('throws with the line number on a missing required field', () => {
    expect(() => parseEvalCaseLine('{"expected_sources": []}', 3)).toThrow(/retrieval\.jsonl:3/)
  })
})

// --- the actual evals/retrieval.jsonl file parses cleanly -------------------

describe('evals/retrieval.jsonl', () => {
  it('has exactly 30 valid, parseable questions', async () => {
    const raw = await readFile(path.resolve(process.cwd(), 'evals/retrieval.jsonl'), 'utf8')
    const lines = raw.split('\n').filter((l) => l.trim() !== '')
    expect(lines).toHaveLength(30)
    const cases = lines.map((line, i) => parseEvalCaseLine(line, i + 1))
    expect(cases.every((c) => c.question.length > 0)).toBe(true)
  })

  it('has exactly 3 negative cases (no expected sources)', async () => {
    const raw = await readFile(path.resolve(process.cwd(), 'evals/retrieval.jsonl'), 'utf8')
    const lines = raw.split('\n').filter((l) => l.trim() !== '')
    const cases = lines.map((line, i) => parseEvalCaseLine(line, i + 1))
    const negatives = cases.filter((c) => c.expected_sources.length === 0)
    expect(negatives).toHaveLength(3)
  })
})
