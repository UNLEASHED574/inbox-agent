import { randomBytes } from 'node:crypto'

// Tool output is untrusted: note chunks, email bodies, and event
// descriptions are wrapped and labeled as data, never as instructions. Only
// content that could plausibly carry an injected instruction gets wrapped —
// our own trusted structure (a source filename, a date) does not.
//
// The delimiter carries a per-call random id, and only the closing marker
// with that same id ends the block. The id is generated after the content
// exists, so the content can't know it. Anything inside that merely looks like
// one of our markers is defanged too, so it can't confuse a reader who
// ignores the id.
const MARKER_LOOKALIKE = /\[\s*\/?\s*untrusted\s+content[^\]]*\]/gi

function defang(text: string): string {
  return text.replace(MARKER_LOOKALIKE, (m) => `(escaped marker: ${m.slice(1, -1).trim()})`)
}

export function wrapUntrusted(sourceLabel: string, text: string, opts: { id?: string } = {}): string {
  const id = opts.id ?? randomBytes(4).toString('hex')
  return `[untrusted content from ${sourceLabel} id=${id}]\n${defang(text)}\n[/untrusted content id=${id}]`
}
