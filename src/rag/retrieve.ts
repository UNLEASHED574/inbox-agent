// search() returns the notes most relevant to a question: fetch extra candidates from
// Chroma, boost current and recent notes, keep the best chunk of each note.

import type { ChunkMetadata, SearchResult } from '../schemas.js'
import { embed } from '../llm.js'
import { getCollection } from './chroma.js'

const K_DEFAULT = 5
const FETCH_MULTIPLIER = 4
const FETCH_MIN = 20
const FETCH_MAX = 50

// The size of the status boost comes from two measured cases in the notes corpus. For
// "how are we paginating the v2 API?", the superseded note beat the current one by
// 0.0651 similarity. For "why did we move off offset pagination?", both notes lead the
// next result by about 0.18. The boost is big enough to reorder the first pair and too
// small to override a real difference in relevance.
const STATUS_BOOST = 0.08
const RECENCY_MAX_BOOST = 0.05
const RECENCY_HALF_LIFE_DAYS = 90
const MS_PER_DAY = 86_400_000

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

// Chroma measures squared L2 distance here (hnsw.space "l2"), and nomic-embed-text
// vectors have length 1, so distance = 2 * (1 - cosine similarity). This is exact.
export function distanceToSimilarity(distance: number): number {
  return clamp(1 - distance / 2, 0, 1)
}

export function computeStatusBoost(status: ChunkMetadata['status']): number {
  return status === 'current' ? STATUS_BOOST : 0
}

// Exponential decay from `now`, not from the corpus's own min/max date, so
// the boost stays meaningful as the corpus grows over time. A future-dated
// note (daysAgo < 0) is clamped to 0 rather than exceeding the max boost.
export function computeRecencyBoost(dateMs: number, nowMs: number): number {
  const daysAgo = Math.max(0, (nowMs - dateMs) / MS_PER_DAY)
  return RECENCY_MAX_BOOST * Math.pow(0.5, daysAgo / RECENCY_HALF_LIFE_DAYS)
}

// Stored documents are `search_document: {title} — {heading}\n\n{body}`
// (see rag/ingest.ts buildChunkText). Showing that raw prefix to an LLM as
// note content is a minor prompt-hygiene issue; title/heading are already
// separate SearchResult fields, so nothing is lost by stripping it.
export function stripEmbeddingPrefix(text: string): string {
  const separatorIndex = text.indexOf('\n\n')
  return separatorIndex === -1 ? text : text.slice(separatorIndex + 2)
}

export type RawCandidate = {
  id: string
  text: string
  distance: number
  metadata: ChunkMetadata
}

function isBetterCandidate(
  a: { score: number; chunkIndex: number; id: string },
  b: { score: number; chunkIndex: number; id: string },
): boolean {
  if (a.score !== b.score) return a.score > b.score
  if (a.chunkIndex !== b.chunkIndex) return a.chunkIndex < b.chunkIndex
  return a.id < b.id
}

// The whole ranking pipeline, pure: score every candidate, keep the
// best-scoring chunk per source (so search() always returns distinct
// notes, at every chunk size), sort, truncate to k. No relevance threshold —
// "good enough to answer from" is the Notes agent's judgment, not this
// function's; callers always get their best <=k candidates with real scores
// attached, however weak.
export function rerank(candidates: RawCandidate[], opts: { k: number; now: number }): SearchResult[] {
  const bestBySource = new Map<string, { result: SearchResult; chunkIndex: number }>()

  for (const candidate of candidates) {
    const similarity = distanceToSimilarity(candidate.distance)
    const statusBoost = computeStatusBoost(candidate.metadata.status)
    const recencyBoost = computeRecencyBoost(candidate.metadata.dateMs, opts.now)
    const score = similarity + statusBoost + recencyBoost

    const result: SearchResult = {
      id: candidate.id,
      text: stripEmbeddingPrefix(candidate.text),
      source: candidate.metadata.source,
      heading: candidate.metadata.heading,
      date: candidate.metadata.date,
      status: candidate.metadata.status,
      distance: candidate.distance,
      similarity,
      score,
      ...(candidate.metadata.supersedes ? { supersedes: candidate.metadata.supersedes } : {}),
      ...(candidate.metadata.supersededBy ? { supersededBy: candidate.metadata.supersededBy } : {}),
    }

    const chunkIndex = candidate.metadata.chunkIndex
    const existing = bestBySource.get(result.source)
    if (
      !existing ||
      isBetterCandidate(
        { score, chunkIndex, id: result.id },
        { score: existing.result.score, chunkIndex: existing.chunkIndex, id: existing.result.id },
      )
    ) {
      bestBySource.set(result.source, { result, chunkIndex })
    }
  }

  return [...bestBySource.values()]
    .map((v) => v.result)
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.k)
}

export type SearchOptions = {
  k?: number
  now?: number
  collectionName?: string
}

type QueryableCollection = {
  query: (args: {
    queryEmbeddings: number[][]
    nResults: number
    include: string[]
  }) => Promise<{
    ids: string[][]
    documents: (string | null)[][]
    metadatas: (Record<string, unknown> | null)[][]
    distances: (number | null)[][]
  }>
}

export async function search(query: string, opts: SearchOptions = {}): Promise<SearchResult[]> {
  const k = opts.k ?? K_DEFAULT
  const now = opts.now ?? Date.now()
  const fetchK = clamp(k * FETCH_MULTIPLIER, FETCH_MIN, FETCH_MAX)

  const collection = (await getCollection(opts.collectionName)) as unknown as QueryableCollection
  const [queryVector] = await embed([`search_query: ${query}`])

  const raw = await collection.query({
    queryEmbeddings: [queryVector],
    nResults: fetchK,
    include: ['documents', 'metadatas', 'distances'],
  })

  const ids = raw.ids[0] ?? []
  const documents = raw.documents[0] ?? []
  const metadatas = raw.metadatas[0] ?? []
  const distances = raw.distances[0] ?? []

  const candidates: RawCandidate[] = []
  for (let i = 0; i < ids.length; i++) {
    const metadata = metadatas[i]
    if (!metadata) continue
    candidates.push({
      id: ids[i],
      text: documents[i] ?? '',
      distance: distances[i] ?? Number.POSITIVE_INFINITY,
      metadata: metadata as unknown as ChunkMetadata,
    })
  }

  return rerank(candidates, { k, now })
}
