// The Gmail grant this app is allowed to hold. gmail.readonly is needed to
// search and read; gmail.compose is needed for drafts, and also authorizes
// sending (Google has no draft-only scope), so the tool allowlist in
// workspace.ts — not this grant — is what rules sending out. Anything broader
// than this pair is a misconfiguration worth failing on.
export const GMAIL_REQUIRED_SCOPES = ['gmail.readonly', 'gmail.compose'] as const

export type ScopeCheck = { ok: boolean; message: string }

const URL_PREFIX = 'https://www.googleapis.com/auth/'

function shortName(scope: string): string {
  return scope.startsWith(URL_PREFIX) ? scope.slice(URL_PREFIX.length) : scope
}

// Reads the `scopes` key gmail-mcp writes next to the tokens (never the
// tokens themselves). If the key is absent the server falls back to its own
// broader defaults (gmail.modify, gmail.settings.basic), so absence is a
// failure, not a pass.
export function checkGmailTokenScopes(tokenFile: unknown): ScopeCheck {
  const scopes = (tokenFile as { scopes?: unknown } | null)?.scopes
  if (typeof tokenFile !== 'object' || tokenFile === null) {
    return { ok: false, message: 'token file is not a JSON object' }
  }
  if (!Array.isArray(scopes) || !scopes.every((s) => typeof s === 'string')) {
    return { ok: false, message: 'token file has no `scopes` list — gmail-mcp would assume its broader default scopes' }
  }
  const granted = new Set(scopes.map(shortName))
  const missing = GMAIL_REQUIRED_SCOPES.filter((s) => !granted.has(s))
  const extra = [...granted].filter((s) => !(GMAIL_REQUIRED_SCOPES as readonly string[]).includes(s))
  if (missing.length) {
    return { ok: false, message: `missing ${missing.join(', ')} — tick every permission box on the consent screen and re-run pnpm mcp:auth gmail` }
  }
  if (extra.length) {
    return { ok: false, message: `broader than intended: also granted ${extra.join(', ')}` }
  }
  return { ok: true, message: `granted exactly ${GMAIL_REQUIRED_SCOPES.join(', ')}` }
}
