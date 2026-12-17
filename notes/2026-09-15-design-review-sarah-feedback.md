---
title: Design review — Sarah's feedback on the v2 spec, idempotency keys adopted
date: 2026-09-15
type: design
project: atlas
people: [sarah-chen, maya-okonkwo, dev-patel]
tags: [spec, idempotency, ulid, api-v2]
status: current
---

## Context

Sarah's pass over the accumulated v2 spec conventions ahead of the SDK generation work starting, resolving two open items left dangling in the July spec conventions doc: identifier format and request idempotency.

## Sarah's pushback on ULIDs

Sarah raised a concern about ULIDs being lexicographically sortable by creation time: for a resource like `refunds`, sortable ids leak approximate creation-order and volume to anyone who can see two ids, which she considered a minor information-disclosure smell (a partner comparing two refund ids from different merchants could infer relative timing and roughly how many refunds happened between them).

The concern was discussed and **ULIDs are kept** — Maya's counter was that the same information is already visible via `created_at` timestamps that ship on every resource anyway, so switching to a non-sortable id (UUIDv4) would remove a genuine partner-facing convenience (sortable ids for the reconciliation workflows) without actually closing the disclosure concern. Sarah agreed the timestamp field made the objection moot and withdrew it; this is recorded so the reasoning doesn't need re-litigating if it comes up again.

## Idempotency keys — adopted

Separately, and this is the actual new decision from this review: v2 **write endpoints (POST) require an `Idempotency-Key` header**. The client generates a unique key (a UUID is recommended, not enforced) per logical write attempt; if the same key is retried within 24 hours, the API returns the original response rather than performing the write again.

This was an open item since the July spec conventions doc and got resolved here rather than in its own decision note, since it fell naturally out of Sarah's spec pass. Motivation: partners retrying a payment creation request after a timeout, with no idempotency guarantee, is a known source of duplicate-charge incidents on v1, and it came up again during the auth migration design discussion about token-refresh retries.

The 24-hour window matches the OAuth2 access token's practical retry window with margin; a request retried well outside that window is treated as a new attempt.

## Open questions

- Whether idempotency keys are required or merely recommended on `refunds` writes specifically, given refunds are already scoped to a single payment and harder to accidentally duplicate. Leaning required, for consistency, but not finalized.
