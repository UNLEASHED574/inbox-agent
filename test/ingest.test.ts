import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'
import type { ParsedNote } from '../src/schemas.js'

vi.mock('../src/llm.js', () => ({ embed: vi.fn() }))
vi.mock('../src/rag/chroma.js', () => ({ getCollection: vi.fn() }))

const { embed } = await import('../src/llm.js')
const { getCollection } = await import('../src/rag/chroma.js')
const { estimateTokens, parseNote, splitSections, chunkNote, buildChunkText, ingest } = await import(
  '../src/rag/ingest.js'
)

// --- fixtures -----------------------------------------------------------

function noteFixtureText(
  overrides: Partial<{
    title: string
    date: string
    type: string
    project: string
    people: string[]
    tags: string[]
    status: string
    extra: string
  }> = {},
): string {
  const fm = {
    title: 'Fixture note',
    date: '2026-01-01',
    type: 'decision',
    project: 'atlas',
    people: ['sarah-chen'],
    tags: ['fixture'],
    status: 'current',
    extra: '',
    ...overrides,
  }
  return (
    `---\n` +
    `title: ${fm.title}\n` +
    `date: ${fm.date}\n` +
    `type: ${fm.type}\n` +
    `project: ${fm.project}\n` +
    `people: [${fm.people.join(', ')}]\n` +
    `tags: [${fm.tags.join(', ')}]\n` +
    `status: ${fm.status}\n` +
    `${fm.extra}` +
    `---\n` +
    `\n## Context\nSome context text for the fixture note.\n\n## Decision\nSome decision text.\n`
  )
}

function makeParsedNote(overrides: Partial<ParsedNote> = {}, body?: string): ParsedNote {
  return {
    source: 'test-note.md',
    fileHash: 'fixture-hash',
    frontmatter: {
      title: 'Test Note',
      date: '2026-01-01',
      type: 'decision',
      project: 'atlas',
      people: ['sarah-chen'],
      tags: ['test'],
      status: 'current',
    },
    body: body ?? '## Context\nSome context text.\n\n## Decision\nSome decision text.',
    ...overrides,
  }
}

// --- estimateTokens -------------------------------------------------------

describe('estimateTokens', () => {
  it('is chars/4, rounded up', () => {
    expect(estimateTokens('')).toBe(0)
    expect(estimateTokens('abcd')).toBe(1)
    expect(estimateTokens('abcde')).toBe(2)
    expect(estimateTokens('a'.repeat(400))).toBe(100)
  })
})

// --- frontmatter parsing ----------------------------------------------------

describe('parseNote — frontmatter', () => {
  it('parses all required keys and flow arrays', () => {
    const note = parseNote(noteFixtureText(), 'fixture.md')
    expect(note.frontmatter.title).toBe('Fixture note')
    expect(note.frontmatter.date).toBe('2026-01-01')
    expect(note.frontmatter.type).toBe('decision')
    expect(note.frontmatter.project).toBe('atlas')
    expect(note.frontmatter.people).toEqual(['sarah-chen'])
    expect(note.frontmatter.tags).toEqual(['fixture'])
    expect(note.frontmatter.status).toBe('current')
  })

  it('parses an optional supersedes field when present', () => {
    const note = parseNote(noteFixtureText({ extra: 'supersedes: 2026-01-01-other.md\n' }), 'fixture.md')
    expect(note.frontmatter.supersedes).toBe('2026-01-01-other.md')
  })

  it('computes a content hash over the raw file bytes', () => {
    const raw = noteFixtureText()
    const a = parseNote(raw, 'fixture.md')
    const b = parseNote(raw, 'fixture.md')
    const c = parseNote(noteFixtureText({ title: 'Different' }), 'fixture.md')
    expect(a.fileHash).toBe(b.fileHash)
    expect(a.fileHash).not.toBe(c.fileHash)
  })

  it('throws with the filename when a line has no colon', () => {
    const raw = noteFixtureText({ extra: 'this is not a valid line\n' })
    expect(() => parseNote(raw, 'broken.md')).toThrow(/broken\.md/)
  })

  it('rejects block-style YAML lists rather than coercing them', () => {
    const raw = noteFixtureText({ extra: 'notes:\n  - first\n  - second\n' })
    expect(() => parseNote(raw, 'broken.md')).toThrow(/malformed frontmatter line/)
  })

  it('rejects an unknown enum value', () => {
    const raw = noteFixtureText({ type: 'bogus' })
    expect(() => parseNote(raw, 'broken.md')).toThrow(/invalid frontmatter/)
  })

  it('rejects frontmatter missing a required key', () => {
    const raw = noteFixtureText().replace('status: current\n', '')
    expect(() => parseNote(raw, 'broken.md')).toThrow(/invalid frontmatter/)
  })

  it('throws when the file has no opening frontmatter fence', () => {
    expect(() => parseNote('## Context\nno frontmatter here\n', 'broken.md')).toThrow(
      /missing a frontmatter block/,
    )
  })

  it('throws when the frontmatter fence is never closed', () => {
    expect(() => parseNote('---\ntitle: X\n\n## Context\nbody\n', 'broken.md')).toThrow(
      /unterminated frontmatter block/,
    )
  })
})

// --- heading sections -----------------------------------------------------

describe('splitSections', () => {
  it('splits on ## headings, preserving order and trimmed text', () => {
    const sections = splitSections('## Context\nFirst.\n\n## Decision\nSecond.\n')
    expect(sections).toEqual([
      { heading: 'Context', text: 'First.' },
      { heading: 'Decision', text: 'Second.' },
    ])
  })

  it('does not treat a "## " line inside a fenced code block as a heading', () => {
    const body = '## Context\nBefore.\n\n```\n## Not A Heading\nfenced content\n```\n\nAfter.\n'
    const sections = splitSections(body)
    expect(sections).toHaveLength(1)
    expect(sections[0].heading).toBe('Context')
    expect(sections[0].text).toContain('## Not A Heading')
    expect(sections[0].text).toContain('fenced content')
  })

  it('throws on content before the first heading', () => {
    expect(() => splitSections('stray text\n\n## Context\nbody\n', 'broken.md')).toThrow(
      /content before its first/,
    )
  })

  it('throws on non-heading text with no headings at all', () => {
    expect(() => splitSections('just a paragraph, no headings', 'broken.md')).toThrow(
      /content before its first/,
    )
  })

  it('throws when the body is empty or blank', () => {
    expect(() => splitSections('', 'broken.md')).toThrow(/has no "## " headings/)
    expect(() => splitSections('\n\n  \n', 'broken.md')).toThrow(/has no "## " headings/)
  })
})

// --- chunking: pack-and-split ----------------------------------------------

describe('chunkNote — packing', () => {
  it('packs several small sections into a single chunk', () => {
    const note = makeParsedNote(
      {},
      `## A\n${'a'.repeat(80)}\n\n## B\n${'b'.repeat(80)}\n\n## C\n${'c'.repeat(80)}`,
    )
    const chunks = chunkNote(note, { chunkTokens: 100, overlapTokens: 10 })
    expect(chunks).toHaveLength(1)
    expect(chunks[0].metadata.heading).toBe('A · B · C')
    expect(chunks[0].text).toContain('## A')
    expect(chunks[0].text).toContain('## B')
    expect(chunks[0].text).toContain('## C')
  })

  it('isolates and splits an oversized section instead of merging it with neighbors', () => {
    const note = makeParsedNote(
      {},
      `## A\n${'a'.repeat(80)}\n\n## B\n${'b'.repeat(600)}\n\n## C\n${'c'.repeat(80)}`,
    )
    const chunks = chunkNote(note, { chunkTokens: 100, overlapTokens: 10 })
    // A alone, B split into 2 windows (600 chars / 400-char target with 40-char overlap), C alone
    expect(chunks).toHaveLength(4)
    expect(chunks[0].metadata.heading).toBe('A')
    expect(chunks[1].metadata.heading).toBe('B')
    expect(chunks[2].metadata.heading).toBe('B')
    expect(chunks[3].metadata.heading).toBe('C')
  })

  it('never merges sections across two different notes', () => {
    const noteA = makeParsedNote({ source: 'a.md' }, '## Only\nsection a')
    const noteB = makeParsedNote({ source: 'b.md' }, '## Only\nsection b')
    const chunksA = chunkNote(noteA, { chunkTokens: 400, overlapTokens: 50 })
    const chunksB = chunkNote(noteB, { chunkTokens: 400, overlapTokens: 50 })
    expect(chunksA.every((c) => c.metadata.source === 'a.md')).toBe(true)
    expect(chunksB.every((c) => c.metadata.source === 'b.md')).toBe(true)
    expect(chunksA.map((c) => c.text).join()).not.toContain('section b')
  })

  it('rejects an overlap configuration that is not smaller than the chunk target', () => {
    const note = makeParsedNote()
    expect(() => chunkNote(note, { chunkTokens: 100, overlapTokens: 100 })).toThrow(/overlapTokens/)
  })
})

describe('chunkNote — splitting with overlap', () => {
  it('splits an oversized section into overlapping windows at the expected boundaries', () => {
    // 300 unique 4-char blocks ("0000".."0299") = 1200 chars, ~300 tokens.
    const bigText = Array.from({ length: 300 }, (_, i) => String(i).padStart(4, '0')).join('')
    const note = makeParsedNote({}, `## Big\n${bigText}`)

    // chunkTokens=100 -> 400-char windows; overlapTokens=20 -> 80-char overlap
    const chunks = chunkNote(note, { chunkTokens: 100, overlapTokens: 20 })
    expect(chunks).toHaveLength(4)

    const windowTextOf = (text: string) => text.slice(text.indexOf('## Big\n') + '## Big\n'.length)
    const windows = chunks.map((c) => windowTextOf(c.text))

    expect(windows[0]).toHaveLength(400)
    expect(windows[0].startsWith('0000')).toBe(true)
    expect(windows[0].endsWith('0099')).toBe(true)

    expect(windows[1].startsWith('0080')).toBe(true)
    expect(windows[1].endsWith('0179')).toBe(true)

    expect(windows[2].startsWith('0160')).toBe(true)
    expect(windows[2].endsWith('0259')).toBe(true)

    expect(windows[3].startsWith('0240')).toBe(true)
    expect(windows[3].endsWith('0299')).toBe(true)

    // Consecutive windows genuinely share the overlap region, not just by
    // virtue of coming from the same source string.
    for (let i = 0; i < windows.length - 1; i++) {
      expect(windows[i].slice(-80)).toBe(windows[i + 1].slice(0, 80))
    }
  })
})

describe('chunkNote — determinism and metadata', () => {
  it('produces byte-identical ids and text across two calls', () => {
    const note = makeParsedNote()
    const a = chunkNote(note, { chunkTokens: 400, overlapTokens: 50 })
    const b = chunkNote(note, { chunkTokens: 400, overlapTokens: 50 })
    expect(a.map((c) => c.id)).toEqual(b.map((c) => c.id))
    expect(a.map((c) => c.text)).toEqual(b.map((c) => c.text))
    expect(a).toEqual(b)
  })

  it('builds deterministic ids from source and chunk index', () => {
    const note = makeParsedNote({ source: '2026-08-11-decision-pagination-cursor.md' })
    const chunks = chunkNote(note, { chunkTokens: 400, overlapTokens: 50 })
    chunks.forEach((c, i) => {
      expect(c.id).toBe(`2026-08-11-decision-pagination-cursor.md#${i}`)
    })
  })

  it('carries source, heading, and date on every chunk', () => {
    const note = makeParsedNote()
    const chunks = chunkNote(note, { chunkTokens: 400, overlapTokens: 50 })
    for (const chunk of chunks) {
      expect(chunk.metadata.source).toBe(note.source)
      expect(chunk.metadata.date).toBe(note.frontmatter.date)
      expect(typeof chunk.metadata.heading).toBe('string')
      expect(chunk.metadata.heading.length).toBeGreaterThan(0)
    }
  })

  it('comma-joins people and tags, and carries dateMs and fileHash', () => {
    const note = makeParsedNote({
      frontmatter: {
        title: 'Test Note',
        date: '2026-08-11',
        type: 'decision',
        project: 'atlas',
        people: ['sarah-chen', 'dev-patel'],
        tags: ['pagination', 'api-v2'],
        status: 'current',
      },
    })
    const [chunk] = chunkNote(note, { chunkTokens: 400, overlapTokens: 50 })
    expect(chunk.metadata.people).toBe('sarah-chen,dev-patel')
    expect(chunk.metadata.tags).toBe('pagination,api-v2')
    expect(chunk.metadata.dateMs).toBe(Date.parse('2026-08-11T00:00:00.000Z'))
    expect(chunk.metadata.fileHash).toBe(note.fileHash)
  })

  it('only sets supersedes/supersededBy metadata when present in frontmatter', () => {
    const withoutLink = makeParsedNote()
    const [chunk] = chunkNote(withoutLink, { chunkTokens: 400, overlapTokens: 50 })
    expect(chunk.metadata.supersedes).toBeUndefined()

    const withLink = makeParsedNote({
      frontmatter: { ...withoutLink.frontmatter, supersedes: '2026-06-01-old.md' },
    })
    const [linkedChunk] = chunkNote(withLink, { chunkTokens: 400, overlapTokens: 50 })
    expect(linkedChunk.metadata.supersedes).toBe('2026-06-01-old.md')
  })
})

// --- buildChunkText ---------------------------------------------------------

describe('buildChunkText', () => {
  it('embeds the nomic search_document prefix, title, and heading', () => {
    const text = buildChunkText({ title: 'Cursor pagination replaces offset', heading: 'Rationale', body: 'body text' })
    expect(text).toBe('search_document: Cursor pagination replaces offset — Rationale\n\nbody text')
  })
})

// --- ingest() orchestration, everything mocked ------------------------------

class FakeCollection {
  store = new Map<string, { metadata: Record<string, unknown> }>()

  async get(_args: { include: string[] }) {
    return { metadatas: [...this.store.values()].map((v) => v.metadata) }
  }

  async delete(args: { where: Record<string, unknown> }) {
    const source = args.where.source
    for (const [id, v] of this.store) {
      if (v.metadata.source === source) this.store.delete(id)
    }
  }

  async upsert(args: { ids: string[]; embeddings: number[][]; documents: string[]; metadatas: Record<string, unknown>[] }) {
    args.ids.forEach((id, i) => this.store.set(id, { metadata: args.metadatas[i] }))
  }
}

async function withTempNotesDir(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'ingest-test-'))
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(dir, name), content, 'utf8')
  }
  return dir
}

describe('ingest — incremental reconciliation', () => {
  it('makes zero embed calls when a file is unchanged', async () => {
    const raw = noteFixtureText()
    const dir = await withTempNotesDir({ 'note-a.md': raw })
    try {
      const parsed = parseNote(raw, 'note-a.md')
      const fake = new FakeCollection()
      fake.store.set('note-a.md#0', { metadata: { source: 'note-a.md', fileHash: parsed.fileHash } })

      vi.mocked(getCollection).mockResolvedValue(fake as unknown as Awaited<ReturnType<typeof getCollection>>)
      vi.mocked(embed).mockClear()

      const report = await ingest({ notesDir: dir })

      expect(report.unchanged).toBe(1)
      expect(report.ingested).toBe(0)
      expect(report.embedCalls).toBe(0)
      expect(embed).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('deletes then re-embeds when a file has changed', async () => {
    const raw = noteFixtureText()
    const dir = await withTempNotesDir({ 'note-a.md': raw })
    try {
      const fake = new FakeCollection()
      fake.store.set('note-a.md#0', { metadata: { source: 'note-a.md', fileHash: 'stale-hash' } })

      vi.mocked(getCollection).mockResolvedValue(fake as unknown as Awaited<ReturnType<typeof getCollection>>)
      vi.mocked(embed).mockClear()
      vi.mocked(embed).mockImplementation(async (texts) => texts.map(() => [0.1, 0.2, 0.3]))

      const report = await ingest({ notesDir: dir })

      expect(report.ingested).toBe(1)
      expect(report.unchanged).toBe(0)
      expect(embed).toHaveBeenCalled()

      const expectedHash = parseNote(raw, 'note-a.md').fileHash
      expect(fake.store.get('note-a.md#0')?.metadata.fileHash).toBe(expectedHash)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('deletes chunks for a file that no longer exists on disk, with no upsert', async () => {
    const dir = await withTempNotesDir({})
    try {
      const fake = new FakeCollection()
      fake.store.set('ghost.md#0', { metadata: { source: 'ghost.md', fileHash: 'whatever' } })

      vi.mocked(getCollection).mockResolvedValue(fake as unknown as Awaited<ReturnType<typeof getCollection>>)
      vi.mocked(embed).mockClear()

      const report = await ingest({ notesDir: dir })

      expect(report.removed).toBe(1)
      expect(report.filesScanned).toBe(0)
      expect(embed).not.toHaveBeenCalled()
      expect(fake.store.has('ghost.md#0')).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
