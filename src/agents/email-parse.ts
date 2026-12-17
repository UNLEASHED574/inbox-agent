// Pure parsing and shaping for gmail-mcp's text output. Everything here
// treats the input as untrusted third-party text and never throws on a merely
// unusual body — only on output too malformed to use at all.
import { formatLocal } from './dates.js'

const SERVER_WRAPPER = /<\/?untrusted-tool-output>/g

// gmail-mcp wraps every result in its own tags. They are a third party's
// label, not ours, so strip them and let wrapUntrusted add the real one.
function unwrap(text: string): string {
  return text.replace(SERVER_WRAPPER, '').replace(/\r\n?/g, '\n').trim()
}

export type SearchHit = { id: string; subject: string; from: string; dateRaw: string; date: Date | null }

export function parseSearchResults(text: string): SearchHit[] {
  const out: SearchHit[] = []
  for (const block of unwrap(text).split(/\n\s*\n/)) {
    const id = block.match(/^ID:\s*(\S+)/m)?.[1]
    if (!id) continue
    const dateRaw = block.match(/^Date:\s*(.*)$/m)?.[1]?.trim() ?? ''
    const parsed = new Date(dateRaw)
    out.push({
      id,
      subject: block.match(/^Subject:\s*(.*)$/m)?.[1]?.trim() ?? '',
      from: block.match(/^From:\s*(.*)$/m)?.[1]?.trim() ?? '',
      dateRaw,
      date: dateRaw && !Number.isNaN(parsed.getTime()) ? parsed : null,
    })
  }
  return out
}

export type ParsedEmail = {
  threadId: string
  messageId: string
  subject: string
  from: string
  to: string
  dateRaw: string
  date: Date | null
  body: string
}

export function parseEmail(text: string): ParsedEmail {
  const clean = unwrap(text)
  const split = clean.search(/\n\s*\n/)
  const head = split === -1 ? clean : clean.slice(0, split)
  const body = split === -1 ? '' : clean.slice(split).trim()
  const header = (name: string) => head.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'mi'))?.[1]?.trim()

  const need = (name: string) => {
    const v = header(name)
    if (!v) throw new Error(`email: could not parse read_email output — missing header "${name}"`)
    return v
  }
  const dateRaw = header('Date') ?? ''
  const parsed = new Date(dateRaw)
  return {
    threadId: need('Thread ID'),
    messageId: need('Message-ID'),
    subject: header('Subject') || '(no subject)',
    from: need('From'),
    to: header('To') ?? '',
    dateRaw,
    date: dateRaw && !Number.isNaN(parsed.getTime()) ? parsed : null,
    body,
  }
}

// The bare address from a From header. Throws unless exactly one clear
// address is present — a reply must never guess its recipient.
export function extractAddress(from: string): string {
  const bracket = from.match(/<([^<>\s,;]+@[^<>\s,;]+)>/)
  const bare = from.match(/^\s*([^\s<>",;]+@[^\s<>",;]+)\s*$/)
  const address = bracket?.[1] ?? bare?.[1]
  if (!address) throw new Error(`email: could not determine the sender address from "${from.slice(0, 100)}"`)
  return address
}

const ATTRIBUTION = /^On .{3,300}wrote:\s*$/
const ORIGINAL_MESSAGE = /^-{2,}\s*Original Message\s*-{2,}\s*$/i
const SIGNATURE_DELIMITER = /^--\s?$/
const MOBILE_FOOTER = /^Sent from my (iPhone|iPad|Android|phone|mobile)/i
const OUTLOOK_FROM = /^From:\s.+/
const OUTLOOK_FOLLOWUP = /^(Sent|Date|To|Subject):\s/

const TRUNCATED = '[… truncated]'

function cutIndex(lines: string[]): number {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (ATTRIBUTION.test(line)) return i
    // An attribution wrapped over two lines: "On ... <addr>" / "wrote:".
    if (line.startsWith('On ') && /^wrote:\s*$/.test(lines[i + 1] ?? '')) return i
    if (ORIGINAL_MESSAGE.test(line) || SIGNATURE_DELIMITER.test(line) || MOBILE_FOOTER.test(line)) return i
    if (OUTLOOK_FROM.test(line) && lines.slice(i + 1, i + 4).some((l) => OUTLOOK_FOLLOWUP.test(l))) return i
  }
  return lines.length
}

// The new text of a message: quoted replies, signatures and mobile footers
// removed, blank-line runs collapsed, and capped. Plain-text only — an
// HTML-only message is out of scope.
export function cleanBody(body: string, maxChars = 1500): string {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const kept = lines
    .slice(0, cutIndex(lines))
    .filter((l) => !l.startsWith('>'))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return kept.length > maxChars ? `${kept.slice(0, maxChars).trimEnd()}\n${TRUNCATED}` : kept
}

export function previewOf(body: string, maxChars = 300): string {
  const flat = cleanBody(body, 5000).replace(/\s+/g, ' ').trim()
  if (!flat) return '(no new text)'
  return flat.length > maxChars ? `${flat.slice(0, maxChars).trimEnd()}…` : flat
}

// The quote appended to a reply draft. Built from the parsed headers and the
// cleaned original, so the user sees exactly what will be quoted.
export function quoteOriginal(email: ParsedEmail): string {
  const quoted = cleanBody(email.body, 1500)
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n')
  return `On ${email.dateRaw || 'an earlier date'}, ${email.from} wrote:\n${quoted || '> (no text)'}`
}

export function displayDate(hit: { date: Date | null; dateRaw: string }, tz: string): string {
  return hit.date ? formatLocal(hit.date, tz) : hit.dateRaw || 'unknown date'
}

export type QueryFilters = { text?: string; from?: string; unreadOnly?: boolean; days?: number }

// Words that act as Gmail operators or boolean syntax are dropped, so a model
// (or text it copied from an email) cannot widen the search to other labels
// or negate terms.
function sanitize(input: string): string {
  return input
    .replace(/["(){}\\]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !w.includes(':') && !/^(OR|AND)$/i.test(w) && !w.startsWith('-'))
    .join(' ')
}

export function buildGmailQuery(f: QueryFilters): string {
  const parts: string[] = []
  const text = f.text ? sanitize(f.text) : ''
  if (text) parts.push(text)
  const from = f.from ? sanitize(f.from) : ''
  if (from) parts.push(`from:(${from})`)
  if (f.unreadOnly) parts.push('is:unread')
  if (f.days) parts.push(`newer_than:${f.days}d`)
  if (parts.length === 0) throw new Error('email: give at least one search filter (text, from, unreadOnly or days)')
  return parts.join(' ')
}
