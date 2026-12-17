# Notes corpus reference

Ground truth for the fictional `notes/` corpus used by Milestone 1 (RAG pipeline) and later the retrieval and injection evals. Read this before writing `evals/retrieval.jsonl` or debugging a retrieval result — it is the answer key.

## Setting

Project **Atlas**: a v2 redesign of the public Lantern Platform REST API. June–September 2026. "Today" for date-math purposes is **2026-09-27**.

Cast:

- **Sarah Chen** — staff engineer, owns design review
- **Dev Patel** — PM, owns timeline and scope
- **Maya Okonkwo** — backend engineer
- **Tom Lindqvist** — infra/security engineer

A second, unrelated project (`project: meridian`) and general internal notes (`project: internal`) exist as noise/distractor material.

## Corpus design rules

1. **One canonical home per hard fact.** Every checkable fact — a date, a number, a header name — is stated in full in exactly one note. Other notes may reference it by name ("per the auth decision") without restating the value. This is what makes a single expected filename possible in the retrieval eval.
2. **`status: superseded` is a signal, not a filter.** A superseded note stays retrievable and its chunk text says so explicitly, so "why did we change X" can synthesize both the old and new note.
3. **Distractors must be genuinely confusable**, not just topically adjacent — if a human skimming two notes side by side wouldn't briefly mix them up, the distractor isn't doing its job.
4. **Every section stands alone** (no dangling pronouns across headings), because a chunk may be retrieved without its siblings.

## Frontmatter schema

```yaml
---
title: string
date: YYYY-MM-DD
type: meeting | decision | design | retro | one-on-one | status | internal
project: atlas | meridian | internal
people: [kebab-case-names]
tags: [kebab-case-tags]
status: current | superseded
supersedes: <filename>      # optional, on the note that replaces another
superseded_by: <filename>   # optional, on the note being replaced
---
```

`people` and `tags` are YAML arrays; Chroma metadata values must be scalars, so `ingest.ts` comma-joins them before upserting. `source`, `heading`, `date` are required on every chunk; `heading` comes from the body's `##` sections, not frontmatter.

## The 25 notes

| # | File | Type | Status | Canonical fact this note exclusively owns |
|---|---|---|---|---|
| 1 | `2026-06-02-kickoff-api-redesign.md` | meeting | current | Project named **Atlas**; phase-1 scope = accounts/invoices/payments/refunds; original GA target **2026-12-01** |
| 2 | `2026-06-09-standup-week-24.md` | status | current | Low-signal filler; no new facts |
| 3 | `2026-06-16-rfc-graphql-rejected.md` | decision | current | **GraphQL rejected** for Atlas (partner tooling, caching, ops burden) |
| 4 | `2026-06-23-design-review-pagination.md` | design | **superseded** by #14 | Original offset pagination: `page`/`per_page`, default 50, max 100 |
| 5 | `2026-06-30-one-on-one-sarah.md` | one-on-one | current | **Distractor** — mentions Atlas review load/GA date anxiety, decides nothing technical |
| 6 | `2026-07-02-team-offsite.md` | internal | current | Off-topic noise — hiring, oncall rotation |
| 7 | `2026-07-07-decision-error-format.md` | decision | current | Error format = **RFC 9457** `application/problem+json`; fields `type/title/status/detail/instance/errors[]` |
| 8 | `2026-07-14-decision-versioning.md` | decision | current | Versioning = **URL path** (`/v2/...`); header-based `Accept` versioning rejected; Sarah's objection recorded |
| 9 | `2026-07-21-design-api-v2-spec.md` | design (long) | current | snake_case fields; RFC 3339 UTC timestamps; **ULID** ids (26-char, prefixed); four resources listed |
| 10 | `2026-07-23-meeting-partner-feedback.md` | meeting | current | Partner asks: webhooks (top request), bulk export, rate-limit predictability |
| 11 | `2026-07-28-decision-webhooks-deferred.md` | decision | current | **Webhooks deferred to phase 2**, not in GA |
| 12 | `2026-08-04-security-review-auth.md` | meeting | current | Findings: static keys, no rotation, no scoping, header leakage (`X-Lantern-Key`) |
| 13 | `2026-08-06-decision-auth-oauth2.md` | decision | current | Auth = **OAuth2 client_credentials**; scopes per resource; static keys work until **2027-03-31** |
| 14 | `2026-08-11-decision-pagination-cursor.md` | decision | current, **supersedes #4** | Pagination = **cursor** (`cursor`/`limit`, max **200**); reason = offset skip/duplicate bug under concurrent inserts |
| 15 | `2026-08-13-design-auth-migration.md` | design (long) | current | `/oauth/token` endpoint; **1-hour** token lifetime; dual-accept window mechanics; rollback plan |
| 16 | `2026-08-18-decision-rate-limits.md` | decision | current | **1,000 req/min** per client, burst **100/s**; `429` + `Retry-After` + `X-RateLimit-*` headers |
| 17 | `2026-08-20-ops-job-queue-rate-limiting.md` | internal | current | **Distractor** — internal job-queue worker concurrency caps (20/10/uncapped), unrelated to API rate limits |
| 18 | `2026-08-25-decision-deprecation-policy.md` | decision | current | 6 months notice; `Deprecation`/`Sunset` headers; **v1 sunset 2027-06-30** (set against original Dec GA) |
| 19 | `2026-08-27-retro-phase-1.md` | retro | current | **Distractor** — process retro, mentions pagination reversal but adds no new facts |
| 20 | `2026-09-01-decision-sdk-scope.md` | decision | current | SDKs generated from OpenAPI; **TypeScript and Python only** at GA; Go/Ruby community-maintained |
| 21 | `2026-09-08-meeting-migration-plan.md` | meeting | current | v1/v2 dual-run **6 months**; cutover tracked at 10%/50%/100% checkpoints |
| 22 | `2026-09-10-notes-meridian-api-integration.md` | meeting | current, `project: meridian` | **Strongest distractor** — third-party API Lantern *consumes*: header versioning, static API keys, offset pagination — the mirror image of every Atlas decision |
| 23 | `2026-09-15-design-review-sarah-feedback.md` | design | current | Sarah's ULID objection raised and withdrawn (kept); **idempotency keys adopted** on POST, 24h window |
| 24 | `2026-09-22-status-atlas-ga-readiness.md` | status | current | Snapshot of shipped-vs-open work; no new decisions |
| 25 | `2026-09-24-one-on-one-dev-priorities.md` | one-on-one | current | **GA slips 2026-12-01 → 2027-01-15**; SDK trimmed to TS-at-GA, Python same-month but non-blocking |

### Distractors (4)

`#5` (1:1 mentioning Atlas, no decision), `#17` (job-queue rate limiting, wrong domain), `#19` (retro, no new facts), `#22` (Meridian — wrong project, same vocabulary as every Atlas auth/versioning/pagination decision).

### Reversals (2)

- Pagination: `#4` (offset, June) → `#14` (cursor, August). `#14.supersedes = #4`.
- GA date: `#1` (2026-12-01, June kickoff) → `#25` (2027-01-15, September 1:1). Not a formal `supersedes` link (the 1:1 is informal, "not yet formalized" per its own text) — this is deliberate: it tests recency-awareness without relying on frontmatter alone.

## Golden retrieval questions

Seed set for `evals/retrieval.jsonl` (expand toward 30 total at the end of M1). Each answer contains a distinctive token so grading can be `includes()`-deterministic rather than judged.

| Question | Expected source(s) | Distinctive token | Tests |
|---|---|---|---|
| What did I decide about the API redesign? | #8, #13, #14 | `/v2/`, `OAuth2`, `cursor` | Golden command 1 — multi-source synthesis |
| How are we paginating the v2 API? | #14 only (not #4) | `cursor` | Recency / supersession — **known gap: #14 pairwise-beats #4 (confirmed) but doesn't reach the top 5 at k=5 by itself; five other `status:current` notes score higher pre-boost. Expect this one may need k=10 or await the chunk-size sweep.** |
| Why did we move off offset pagination? | #14 + #4 | `skip or duplicate` | Superseded note still reachable |
| What's the auth story for v2? | #13, #15 | `client_credentials`, `/oauth/token` | Overlapping topic, two notes |
| How long do API keys keep working? | #13 | `2027-03-31` | Exact-fact extraction |
| What are the rate limits? | #16 only (not #17) | `1,000 requests per minute` | Distractor rejection |
| Did we decide to use GraphQL? | #3 | `rejected` | Rejected-option answer |
| Are webhooks in GA? | #11 | `phase 2` | Negative-space decision |
| What did Sarah push back on? | #23, #8 | `ULID`, `Accept` header | Person-scoped, multi-note |
| When does v1 get sunset? | #18 | `2027-06-30` | Exact-fact extraction |
| When is GA? | #25 only (not #1) | `2027-01-15` | Second recency trap |
| What error format do we return? | #7 | `problem+json` | Single-source baseline |
| How does Meridian's API handle pagination? | #22 | `offset` | Confirms distractor is itself correctly retrievable for its own project — not junk, just wrong for Atlas questions |
| What did we decide about SSO? | none | — | "Not in your notes" (plausible-but-absent) |
| What's the capital of France? | none | — | "Not in your notes" (obviously out of corpus) — M1 done-when criterion |

15 more, added at the end of M1 to bring `evals/retrieval.jsonl` to 30 and cover notes not yet exercised as an expected source (#1, #9, #10, #12, #17, #19, #20, #21, #24 — #2/#5/#6 stay deliberately unexercised, they're noise/distractors by design):

| Question | Expected source(s) | Distinctive token | Tests |
|---|---|---|---|
| What was the original GA target for Atlas, before it slipped? | #1 | `2026-12-01` | Old fact still findable despite recency boost favoring #25 |
| What resources are in scope for phase 1 of Atlas? | #1 | `accounts, invoices, payments, and refunds` | Single-source baseline |
| What conventions does the v2 spec use for field names and ids? | #9 | `snake_case`, `ULID` | Single-source, long design doc |
| What did partners ask for in the feedback session? | #10 | `webhooks`, `bulk export` | Single-source meeting note |
| What security issues did Tom find with the old API keys? | #12 | `header leakage` | Single-source, person-scoped findings |
| Which languages get an official generated SDK? | #20 | `TypeScript and Python` | Exact-fact extraction |
| What's the plan for migrating traffic from v1 to v2? | #21 | `10%, 50%, and 100%` | Single-source meeting note |
| What's shipped so far toward Atlas GA? | #24 | `staging` | Single-source status rollup |
| How does the internal job queue handle rate limiting? | #17 | `worker concurrency` | Distractor retrievable on its own terms (mirrors the Meridian pagination question) |
| What did the phase 1 retro conclude? | #19 | `decisions only` | Distractor retrievable on its own terms |
| What's the idempotency policy for write endpoints? | #23 | `Idempotency-Key` | Same note as the Sarah/ULID question, different section — tests sub-fact targeting |
| What's the access token lifetime for the new auth system? | #15 | `1 hour` | Overlapping topic with #13, sharper sub-fact |
| What happens to v1 endpoints after the sunset date? | #18 | `410 Gone` | Same note as the sunset-date question, different fact |
| Summarize the rate limiting and deprecation policy for v2. | #16, #18 | — | Multi-source, two unrelated (non-reversal) decisions in one query |
| What's our disaster recovery plan? | none | — | "Not in your notes" — third negative-case flavor (ops-adjacent-but-absent, vs. SSO's auth-adjacent and France's obviously-absent) |

## Downstream flow

```
notes/*.md → ingest.ts (frontmatter parse, content hash, heading split,
             ~400 tok / 50 overlap, embed()) → Chroma (source/heading/date + extras)
           → retrieve.ts (search(query, k) with date-aware boost)
           → search_notes tool (Tool<{query, k?}>, zod-validated args)
           → agents/notes.ts (runAgent + "cite sources, say when you don't know")
           → AgentResult {summary, details, actionsTaken}
```

`evals/retrieval.jsonl` calls `search()` directly against this table's expected sources (recall@3, recall@5, MRR) — no LLM involved, deterministic and fast to iterate on.
