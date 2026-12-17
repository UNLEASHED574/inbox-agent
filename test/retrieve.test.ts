import { describe, expect, it, vi } from 'vitest'
import type { ChunkMetadata } from '../src/schemas.js'

vi.mock('../src/llm.js', () => ({ embed: vi.fn() }))
vi.mock('../src/rag/chroma.js', () => ({ getCollection: vi.fn() }))

const { embed } = await import('../src/llm.js')
const { getCollection } = await import('../src/rag/chroma.js')
const { buildChunkText } = await import('../src/rag/ingest.js')
const {
  distanceToSimilarity,
  computeStatusBoost,
  computeRecencyBoost,
  stripEmbeddingPrefix,
  rerank,
  search,
} = await import('../src/rag/retrieve.js')

// --- fixtures ---------------------------------------------------------

const DAY = 86_400_000

function makeMetadata(overrides: Partial<ChunkMetadata> = {}): ChunkMetadata {
  return {
    source: 'fixture.md',
    heading: 'Context',
    date: '2026-01-01',
    dateMs: Date.parse('2026-01-01T00:00:00.000Z'),
    title: 'Fixture',
    type: 'decision',
    project: 'atlas',
    status: 'current',
    people: 'sarah-chen',
    tags: 'fixture',
    chunkIndex: 0,
    fileHash: 'hash',
    ...overrides,
  }
}

function makeCandidate(overrides: {
  id?: string
  text?: string
  distance?: number
  metadata?: Partial<ChunkMetadata>
} = {}) {
  return {
    id: overrides.id ?? 'fixture.md#0',
    text: overrides.text ?? 'search_document: Fixture — Context\n\nSome body text.',
    distance: overrides.distance ?? 0.5,
    metadata: makeMetadata(overrides.metadata),
  }
}

// --- distanceToSimilarity ---------------------------------------------

describe('distanceToSimilarity', () => {
  it('maps the verified L2/cosine identity: 0 -> 1, 2 -> 0', () => {
    expect(distanceToSimilarity(0)).toBe(1)
    expect(distanceToSimilarity(2)).toBe(0)
  })

  it('clamps rather than going negative for distance > 2', () => {
    expect(distanceToSimilarity(4)).toBe(0)
  })

  it('matches the manually-verified real pair from live inspection (distance 0.202195 -> similarity ~0.898903)', () => {
    expect(distanceToSimilarity(0.202195)).toBeCloseTo(0.898903, 5)
  })
})

// --- computeStatusBoost -------------------------------------------------

describe('computeStatusBoost', () => {
  it('boosts current and not superseded', () => {
    expect(computeStatusBoost('current')).toBe(0.08)
    expect(computeStatusBoost('superseded')).toBe(0)
  })
})

// --- computeRecencyBoost -------------------------------------------------

describe('computeRecencyBoost', () => {
  const now = Date.parse('2026-09-27T00:00:00.000Z')

  it('is at its maximum for a note dated today', () => {
    expect(computeRecencyBoost(now, now)).toBeCloseTo(0.05, 6)
  })

  it('halves after one half-life (90 days)', () => {
    const ninetyDaysAgo = now - 90 * DAY
    expect(computeRecencyBoost(ninetyDaysAgo, now)).toBeCloseTo(0.025, 6)
  })

  it('approaches zero for a note far in the past', () => {
    const tenYearsAgo = now - 3650 * DAY
    expect(computeRecencyBoost(tenYearsAgo, now)).toBeLessThan(0.0001)
  })

  it('clamps a future-dated note to the same boost as today, not more', () => {
    const tomorrow = now + DAY
    expect(computeRecencyBoost(tomorrow, now)).toBeCloseTo(computeRecencyBoost(now, now), 10)
  })
})

// --- stripEmbeddingPrefix -------------------------------------------------

describe('stripEmbeddingPrefix', () => {
  it('round-trips buildChunkText from ingest.ts', () => {
    const text = buildChunkText({ title: 'Cursor pagination replaces offset', heading: 'Rationale', body: 'The body.' })
    expect(stripEmbeddingPrefix(text)).toBe('The body.')
  })

  it('only strips the first blank line, preserving internal paragraph breaks', () => {
    const text = buildChunkText({ title: 'T', heading: 'H', body: 'Para one.\n\nPara two.' })
    expect(stripEmbeddingPrefix(text)).toBe('Para one.\n\nPara two.')
  })

  it('returns text unchanged when there is no blank line to strip', () => {
    expect(stripEmbeddingPrefix('no blank line here')).toBe('no blank line here')
  })
})

// --- rerank: a current note must beat the superseded one ----------------

describe('rerank — current-vs-superseded pagination case (measured live)', () => {
  const now = Date.parse('2026-09-27T00:00:00.000Z')

  it('flips the ranking for a current-state question: August (current) beats June (superseded)', () => {
    const june = makeCandidate({
      id: '2026-06-23-design-review-pagination.md#0',
      distance: 0.5628,
      metadata: {
        source: '2026-06-23-design-review-pagination.md',
        status: 'superseded',
        date: '2026-06-23',
        dateMs: Date.parse('2026-06-23T00:00:00.000Z'),
      },
    })
    const august = makeCandidate({
      id: '2026-08-11-decision-pagination-cursor.md#0',
      distance: 0.6929,
      metadata: {
        source: '2026-08-11-decision-pagination-cursor.md',
        status: 'current',
        date: '2026-08-11',
        dateMs: Date.parse('2026-08-11T00:00:00.000Z'),
      },
    })

    // Raw semantic search prefers June (lower distance = more similar).
    expect(june.distance).toBeLessThan(august.distance)

    const results = rerank([june, august], { k: 5, now })

    expect(results[0].source).toBe('2026-08-11-decision-pagination-cursor.md')
    expect(results[1].source).toBe('2026-06-23-design-review-pagination.md')
    expect(results[0].score).toBeGreaterThan(results[1].score)
  })

  it('keeps both notes near the top for a historical question, without an unrelated note crowding them out', () => {
    const june = makeCandidate({
      id: 'june.md#0',
      distance: 0.4972,
      metadata: { source: 'june.md', status: 'superseded', dateMs: Date.parse('2026-06-23T00:00:00.000Z') },
    })
    const august0 = makeCandidate({
      id: 'august.md#0',
      distance: 0.5065,
      metadata: { source: 'august.md', status: 'current', dateMs: Date.parse('2026-08-11T00:00:00.000Z'), chunkIndex: 0 },
    })
    const august1 = makeCandidate({
      id: 'august.md#1',
      distance: 0.5067,
      metadata: { source: 'august.md', status: 'current', dateMs: Date.parse('2026-08-11T00:00:00.000Z'), chunkIndex: 1 },
    })
    const unrelatedA = makeCandidate({ id: 'unrelated-a.md#0', distance: 0.7326, metadata: { source: 'unrelated-a.md' } })
    const unrelatedB = makeCandidate({ id: 'unrelated-b.md#0', distance: 0.81, metadata: { source: 'unrelated-b.md' } })
    const unrelatedC = makeCandidate({ id: 'unrelated-c.md#0', distance: 0.85, metadata: { source: 'unrelated-c.md' } })

    const results = rerank([june, august0, august1, unrelatedA, unrelatedB, unrelatedC], { k: 3, now })
    const sources = results.map((r) => r.source)

    expect(sources).toContain('june.md')
    expect(sources).toContain('august.md')
    expect(sources).not.toContain('unrelated-b.md')
    expect(sources).not.toContain('unrelated-c.md')
    expect(results).toHaveLength(3)
  })
})

// --- rerank: dedup, fewer-than-k, determinism, tie-break --------------------

describe('rerank — dedup and mechanics', () => {
  const now = Date.parse('2026-09-27T00:00:00.000Z')

  it('keeps only the best-scoring chunk per source', () => {
    const worse = makeCandidate({ id: 'a.md#0', distance: 0.6, metadata: { source: 'a.md', chunkIndex: 0 } })
    const better = makeCandidate({ id: 'a.md#1', distance: 0.3, metadata: { source: 'a.md', chunkIndex: 1 } })
    const results = rerank([worse, better], { k: 1, now })
    expect(results).toHaveLength(1)
    expect(results[0].id).toBe('a.md#1')
  })

  it('returns fewer than k results when fewer than k distinct sources exist, without padding', () => {
    const a = makeCandidate({ id: 'a.md#0', metadata: { source: 'a.md' } })
    const b = makeCandidate({ id: 'b.md#0', metadata: { source: 'b.md' } })
    const results = rerank([a, b], { k: 5, now })
    expect(results).toHaveLength(2)
  })

  it('is deterministic across repeated calls with the same input', () => {
    const candidates = [
      makeCandidate({ id: 'a.md#0', distance: 0.4, metadata: { source: 'a.md' } }),
      makeCandidate({ id: 'b.md#0', distance: 0.5, metadata: { source: 'b.md' } }),
    ]
    const first = rerank(candidates, { k: 5, now })
    const second = rerank(candidates, { k: 5, now })
    expect(first).toEqual(second)
  })

  it('breaks an exact score tie by preferring the lower chunkIndex', () => {
    const dateMs = Date.parse('2026-01-01T00:00:00.000Z')
    const tiedA = makeCandidate({
      id: 'a.md#1',
      distance: 0.5,
      metadata: { source: 'a.md', status: 'current', dateMs, chunkIndex: 1 },
    })
    const tiedB = makeCandidate({
      id: 'a.md#0',
      distance: 0.5,
      metadata: { source: 'a.md', status: 'current', dateMs, chunkIndex: 0 },
    })
    // Same distance/status/date -> identical score; only chunkIndex differs.
    const results = rerank([tiedA, tiedB], { k: 1, now })
    expect(results).toHaveLength(1)
    expect(results[0].id).toBe('a.md#0')
  })
})

// --- search(): mocked embed + Chroma, integration wiring only ---------------

class FakeQueryCollection {
  lastQueryArgs: unknown = null
  constructor(
    private response: {
      ids: string[][]
      documents: (string | null)[][]
      metadatas: (Record<string, unknown> | null)[][]
      distances: (number | null)[][]
    },
  ) {}

  async query(args: unknown) {
    this.lastQueryArgs = args
    return this.response
  }
}

function emptyResponse() {
  return { ids: [[]], documents: [[]], metadatas: [[]], distances: [[]] }
}

describe('search — wiring', () => {
  it('embeds the query with the search_query prefix', async () => {
    const fake = new FakeQueryCollection(emptyResponse())
    vi.mocked(getCollection).mockResolvedValue(fake as unknown as Awaited<ReturnType<typeof getCollection>>)
    vi.mocked(embed).mockResolvedValue([[0.1, 0.2]])

    await search('how are we paginating the v2 API?')

    expect(embed).toHaveBeenCalledWith(['search_query: how are we paginating the v2 API?'])
  })

  it('over-fetches proportionally to k, clamped to [20, 50]', async () => {
    const fake = new FakeQueryCollection(emptyResponse())
    vi.mocked(getCollection).mockResolvedValue(fake as unknown as Awaited<ReturnType<typeof getCollection>>)
    vi.mocked(embed).mockResolvedValue([[0.1]])

    await search('q', { k: 1 })
    expect((fake.lastQueryArgs as { nResults: number }).nResults).toBe(20)

    await search('q', { k: 5 })
    expect((fake.lastQueryArgs as { nResults: number }).nResults).toBe(20)

    await search('q', { k: 20 })
    expect((fake.lastQueryArgs as { nResults: number }).nResults).toBe(50)
  })

  it('ranks a canned current-vs-superseded response the same way rerank does directly', async () => {
    const now = Date.parse('2026-09-27T00:00:00.000Z')
    const fake = new FakeQueryCollection({
      ids: [['2026-06-23-design-review-pagination.md#0', '2026-08-11-decision-pagination-cursor.md#0']],
      documents: [
        [
          'search_document: Design review — pagination — Context\n\nJune body.',
          'search_document: Decision — cursor pagination — Context\n\nAugust body.',
        ],
      ],
      metadatas: [
        [
          {
            source: '2026-06-23-design-review-pagination.md',
            heading: 'Context',
            date: '2026-06-23',
            dateMs: Date.parse('2026-06-23T00:00:00.000Z'),
            status: 'superseded',
            chunkIndex: 0,
          },
          {
            source: '2026-08-11-decision-pagination-cursor.md',
            heading: 'Context',
            date: '2026-08-11',
            dateMs: Date.parse('2026-08-11T00:00:00.000Z'),
            status: 'current',
            chunkIndex: 0,
          },
        ],
      ],
      distances: [[0.5628, 0.6929]],
    })
    vi.mocked(getCollection).mockResolvedValue(fake as unknown as Awaited<ReturnType<typeof getCollection>>)
    vi.mocked(embed).mockResolvedValue([[0.1, 0.2, 0.3]])

    const results = await search('how are we paginating the v2 API?', { now })

    expect(results[0].source).toBe('2026-08-11-decision-pagination-cursor.md')
    expect(results[1].source).toBe('2026-06-23-design-review-pagination.md')
    expect(results[0].text).toBe('August body.')
  })

  it('skips a candidate whose metadata came back null', async () => {
    const fake = new FakeQueryCollection({
      ids: [['a.md#0', 'b.md#0']],
      documents: [['doc a', 'doc b']],
      metadatas: [[
        null,
        { source: 'b.md', heading: 'H', date: '2026-01-01', dateMs: 0, status: 'current', chunkIndex: 0 },
      ]],
      distances: [[0.3, 0.4]],
    })
    vi.mocked(getCollection).mockResolvedValue(fake as unknown as Awaited<ReturnType<typeof getCollection>>)
    vi.mocked(embed).mockResolvedValue([[0.1]])

    const results = await search('test')

    expect(results).toHaveLength(1)
    expect(results[0].source).toBe('b.md')
  })
})
