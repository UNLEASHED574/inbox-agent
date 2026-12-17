// `pnpm ingest`: reads notes/*.md, splits them into chunks, embeds the chunks and
// stores them in Chroma. Files that haven't changed are skipped.

import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

import { embed } from '../llm.js'
import { NoteFrontmatter, type Chunk, type ChunkMetadata, type ParsedNote, type Section } from '../schemas.js'
import { getCollection } from './chroma.js'

const CHARS_PER_TOKEN = 4
const DEFAULT_CHUNK_TOKENS = 400
const DEFAULT_OVERLAP_TOKENS = 50
const EMBED_BATCH_SIZE = 32
const DEFAULT_NOTES_DIR = 'notes'

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN)
}

// --- Frontmatter: a strict hand-rolled grammar, not a general YAML parser.
// notes/ is a trust boundary (a note can contain hostile text), so rejecting anything
// outside "key: value" and "key: [a, b, c]" lines is the point. Block lists, nested
// maps and multi-line values throw instead of being guessed at.

function stripQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1)
    }
  }
  return value
}

function splitFrontmatterBlock(raw: string, source: string): { fmLines: string[]; body: string } {
  const lines = raw.split('\n')
  if (lines[0]?.trim() !== '---') {
    throw new Error(`ingest: ${source} is missing a frontmatter block (must start with "---")`)
  }
  const closeIndex = lines.findIndex((line, i) => i >= 1 && line.trim() === '---')
  if (closeIndex === -1) {
    throw new Error(`ingest: ${source} has an unterminated frontmatter block`)
  }
  const fmLines = lines.slice(1, closeIndex)
  const body = lines
    .slice(closeIndex + 1)
    .join('\n')
    .replace(/^\n+/, '')
  return { fmLines, body }
}

const FRONTMATTER_LINE = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/

function parseFrontmatterLines(fmLines: string[], source: string): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {}
  for (const rawLine of fmLines) {
    if (rawLine.trim() === '') continue
    const match = FRONTMATTER_LINE.exec(rawLine)
    if (!match) {
      throw new Error(`ingest: ${source} has a malformed frontmatter line: "${rawLine}"`)
    }
    const [, key, rest] = match
    const value = rest.trim()
    if (value.startsWith('[') && value.endsWith(']')) {
      const inner = value.slice(1, -1).trim()
      result[key] = inner === '' ? [] : inner.split(',').map((item) => stripQuotes(item.trim()))
    } else {
      result[key] = stripQuotes(value)
    }
  }
  return result
}

export function parseNote(raw: string, source: string): ParsedNote {
  const fileHash = createHash('sha256').update(raw).digest('hex')
  const { fmLines, body } = splitFrontmatterBlock(raw, source)
  const rawFrontmatter = parseFrontmatterLines(fmLines, source)
  const result = NoteFrontmatter.safeParse(rawFrontmatter)
  if (!result.success) {
    throw new Error(`ingest: ${source} has invalid frontmatter: ${result.error.message}`)
  }
  return { source, fileHash, frontmatter: result.data, body }
}

// --- Heading sections. Fence-aware: a "## " line inside a ``` code block is
// not a heading. Every note is required to open with a heading — content
// before the first "## " throws rather than being silently dropped.

const HEADING_LINE = /^##\s+(.*)$/
const FENCE_LINE = /^\s*```/

export function splitSections(body: string, source = '<note>'): Section[] {
  const lines = body.split('\n')
  const sections: Section[] = []
  let heading: string | null = null
  let buffer: string[] = []
  let inFence = false

  const flush = () => {
    if (heading !== null) {
      sections.push({ heading, text: buffer.join('\n').trim() })
    }
  }

  for (const line of lines) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence
    }

    const headingMatch = !inFence ? HEADING_LINE.exec(line) : null
    if (headingMatch) {
      flush()
      heading = headingMatch[1].trim()
      buffer = []
      continue
    }

    if (heading === null) {
      if (line.trim() !== '') {
        throw new Error(`ingest: ${source} has content before its first "## " heading`)
      }
      continue
    }

    buffer.push(line)
  }
  flush()

  if (sections.length === 0) {
    throw new Error(`ingest: ${source} has no "## " headings`)
  }

  return sections
}

// --- Chunking: pack-and-split. Sections are the atoms — small ones are
// greedily packed toward chunkTokens, a section that alone exceeds the
// target is split into overlapping windows. Packing never crosses a file
// boundary, and packed section boundaries carry no overlap (they're already
// semantic); overlap only applies within a single oversized section's split.

export function buildChunkText(params: { title: string; heading: string; body: string }): string {
  return `search_document: ${params.title} — ${params.heading}\n\n${params.body}`
}

function splitOversizedSection(text: string, chunkTokens: number, overlapTokens: number): string[] {
  const chunkChars = chunkTokens * CHARS_PER_TOKEN
  const overlapChars = overlapTokens * CHARS_PER_TOKEN
  const windows: string[] = []
  let start = 0
  while (start < text.length) {
    const end = Math.min(start + chunkChars, text.length)
    windows.push(text.slice(start, end))
    if (end >= text.length) break
    start = end - overlapChars
  }
  return windows
}

type PackedGroup = { sections: Section[] }

function packSections(sections: Section[], chunkTokens: number): (PackedGroup | Section)[] {
  const groups: (PackedGroup | Section)[] = []
  let current: Section[] = []
  let currentTokens = 0

  const flush = () => {
    if (current.length > 0) {
      groups.push({ sections: current })
      current = []
      currentTokens = 0
    }
  }

  for (const section of sections) {
    const sectionTokens = estimateTokens(section.text)

    if (sectionTokens > chunkTokens) {
      flush()
      groups.push(section)
      continue
    }

    if (currentTokens + sectionTokens > chunkTokens && current.length > 0) {
      flush()
    }
    current.push(section)
    currentTokens += sectionTokens
  }
  flush()

  return groups
}

export function chunkNote(
  note: ParsedNote,
  opts: { chunkTokens?: number; overlapTokens?: number } = {},
): Chunk[] {
  const chunkTokens = opts.chunkTokens ?? DEFAULT_CHUNK_TOKENS
  const overlapTokens = opts.overlapTokens ?? DEFAULT_OVERLAP_TOKENS
  if (overlapTokens >= chunkTokens) {
    throw new Error(`ingest: overlapTokens (${overlapTokens}) must be less than chunkTokens (${chunkTokens})`)
  }

  const sections = splitSections(note.body, note.source)
  const groups = packSections(sections, chunkTokens)

  const bodies: { heading: string; body: string }[] = []
  for (const group of groups) {
    if ('sections' in group) {
      const heading = group.sections.map((s) => s.heading).join(' · ')
      const body = group.sections.map((s) => `## ${s.heading}\n${s.text}`).join('\n\n')
      bodies.push({ heading, body })
    } else {
      const windows = splitOversizedSection(group.text, chunkTokens, overlapTokens)
      for (const window of windows) {
        bodies.push({ heading: group.heading, body: `## ${group.heading}\n${window}` })
      }
    }
  }

  const dateMs = new Date(`${note.frontmatter.date}T00:00:00.000Z`).getTime()

  return bodies.map(({ heading, body }, chunkIndex) => {
    const metadata: ChunkMetadata = {
      source: note.source,
      heading,
      date: note.frontmatter.date,
      dateMs,
      title: note.frontmatter.title,
      type: note.frontmatter.type,
      project: note.frontmatter.project,
      status: note.frontmatter.status,
      people: note.frontmatter.people.join(','),
      tags: note.frontmatter.tags.join(','),
      chunkIndex,
      fileHash: note.fileHash,
      ...(note.frontmatter.supersedes ? { supersedes: note.frontmatter.supersedes } : {}),
      ...(note.frontmatter.superseded_by ? { supersededBy: note.frontmatter.superseded_by } : {}),
    }

    return {
      id: `${note.source}#${chunkIndex}`,
      text: buildChunkText({ title: note.frontmatter.title, heading, body }),
      metadata,
    }
  })
}

// --- Orchestration: read notes/, hash-compare against what's already in
// Chroma, and only embed + upsert what actually changed.

export type IngestOptions = {
  notesDir?: string
  chunkTokens?: number
  overlapTokens?: number
  collectionName?: string
}

export type IngestReport = {
  filesScanned: number
  unchanged: number
  ingested: number
  removed: number
  chunksWritten: number
  embedCalls: number
}

type UpsertableCollection = {
  get: (args: { include: string[] }) => Promise<{ metadatas: (Record<string, unknown> | null)[] }>
  delete: (args: { where: Record<string, unknown> }) => Promise<unknown>
  upsert: (args: {
    ids: string[]
    embeddings: number[][]
    documents: string[]
    metadatas: Record<string, unknown>[]
  }) => Promise<unknown>
}

async function deleteBySource(collection: UpsertableCollection, source: string): Promise<void> {
  await collection.delete({ where: { source } })
}

async function embedInBatches(
  texts: string[],
  batchSize: number,
  onBatch: () => void,
): Promise<number[][]> {
  const vectors: number[][] = []
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize)
    vectors.push(...(await embed(batch)))
    onBatch()
  }
  return vectors
}

export async function ingest(opts: IngestOptions = {}): Promise<IngestReport> {
  const chunkTokens = opts.chunkTokens ?? DEFAULT_CHUNK_TOKENS
  const overlapTokens = opts.overlapTokens ?? DEFAULT_OVERLAP_TOKENS
  const notesDir = path.resolve(process.cwd(), opts.notesDir ?? DEFAULT_NOTES_DIR)
  const collection = (await getCollection(opts.collectionName)) as unknown as UpsertableCollection

  const allFiles = await readdir(notesDir)
  const files = allFiles.filter((f) => f.endsWith('.md')).sort()
  const currentSources = new Set(files)

  const existing = await collection.get({ include: ['metadatas'] })
  const priorHashBySource = new Map<string, string>()
  for (const meta of existing.metadatas) {
    if (!meta) continue
    const source = meta.source as string
    const fileHash = meta.fileHash as string
    if (!priorHashBySource.has(source)) {
      priorHashBySource.set(source, fileHash)
    }
  }

  const report: IngestReport = {
    filesScanned: files.length,
    unchanged: 0,
    ingested: 0,
    removed: 0,
    chunksWritten: 0,
    embedCalls: 0,
  }

  for (const source of priorHashBySource.keys()) {
    if (!currentSources.has(source)) {
      await deleteBySource(collection, source)
      report.removed++
    }
  }

  for (const file of files) {
    const raw = await readFile(path.join(notesDir, file), 'utf8')
    const note = parseNote(raw, file)
    const priorHash = priorHashBySource.get(file)

    if (priorHash === note.fileHash) {
      report.unchanged++
      continue
    }

    if (priorHash !== undefined) {
      await deleteBySource(collection, file)
    }

    const chunks = chunkNote(note, { chunkTokens, overlapTokens })
    const vectors = await embedInBatches(
      chunks.map((c) => c.text),
      EMBED_BATCH_SIZE,
      () => report.embedCalls++,
    )

    await collection.upsert({
      ids: chunks.map((c) => c.id),
      embeddings: vectors,
      documents: chunks.map((c) => c.text),
      metadatas: chunks.map((c) => c.metadata as unknown as Record<string, unknown>),
    })

    report.ingested++
    report.chunksWritten += chunks.length
  }

  return report
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = await ingest()
  console.log(
    `ingest: ${report.filesScanned} files scanned, ${report.ingested} ingested, ` +
      `${report.unchanged} unchanged, ${report.removed} removed, ` +
      `${report.chunksWritten} chunks written, ${report.embedCalls} embed calls`,
  )
}
