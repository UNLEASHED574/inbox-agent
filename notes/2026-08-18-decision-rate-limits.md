---
title: Decision — rate limits for the v2 API
date: 2026-08-18
type: decision
project: atlas
people: [sarah-chen, maya-okonkwo, tom-lindqvist]
tags: [rate-limits, api-v2, spec]
status: current
---

## Context

Raised at the partner feedback session: the one partner running incident-replay traffic wants documented, predictable limits instead of v1's undocumented throttling, which currently kicks in at different thresholds depending on server load and gives no warning.

## Decision

Each OAuth2 client is rate-limited to **1,000 requests per minute**, sustained, with a **burst allowance of 100 requests per second**. Limits are applied per client, not per endpoint — a client's budget is shared across all resources it calls.

A request over the limit gets a `429 Too Many Requests` response with `application/problem+json` body (per the error format decision), a `Retry-After` header in seconds, and two informational headers on every response, limited or not: `X-RateLimit-Remaining` (requests left in the current window) and `X-RateLimit-Reset` (unix timestamp when the window resets).

## Rationale

1,000/min comfortably covers every current partner's normal traffic with headroom — Maya's traffic analysis from kickoff showed even the busiest partner averaging under 200/min sustained. The limit is there for abuse and runaway-client protection, not to constrain normal usage.

The burst allowance specifically targets the incident-replay use case that prompted this: a partner catching up after downtime needs to fire a short burst without tripping the sustained limit immediately.

Documenting the exact numbers, rather than leaving them opaque as in v1, was the whole point raised in partner feedback — a partner that knows the limit can build backoff logic against it instead of discovering it by trial and error in production.

## Alternatives considered

Tiered limits by partner contract size were discussed and deferred — Dev didn't want the rate-limiting decision blocked on a broader pricing-tier conversation that wasn't otherwise on the Atlas timeline. A single flat limit ships for GA; tiering is a phase 2 candidate.

## Open questions

- Whether the burst allowance needs to be documented publicly or just enforced silently as headroom. Leaning toward documenting it, for the same predictability reason as the base limit.
