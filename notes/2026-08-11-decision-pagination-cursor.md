---
title: Decision — cursor pagination replaces offset
date: 2026-08-11
type: decision
project: atlas
people: [maya-okonkwo, sarah-chen, dev-patel]
tags: [pagination, list-endpoints, api-v2]
status: current
supersedes: 2026-06-23-design-review-pagination.md
---

## Context

The 2026-06-23 design review chose offset pagination for v2 list endpoints, with the known risk — flagged by Maya at the time and accepted by Sarah as low-probability — that offset paging can skip or duplicate rows when the underlying table has concurrent inserts between page requests. Maya re-raised this after load-testing the invoice list endpoint against a write-heavy simulation and reproduced the problem directly: at realistic insert rates, roughly 1 in 40 page-2-or-later requests either skipped or duplicated at least one invoice.

## Decision

v2 list endpoints use **cursor pagination**, replacing the offset scheme decided on 2026-06-23. This decision **supersedes** that one; offset pagination as specified there does not ship.

Two query parameters, identical across every list endpoint:

- `cursor` — an opaque, base64-encoded string representing a position in the result set. Omit it to get the first page.
- `limit` — page size, default `50`, **maximum 200**.

Responses carry a `meta` object with `next_cursor` (null on the last page) and `has_more` (boolean). There is no `total_count` and no arbitrary page-jump — both were offset-scheme features that cursor pagination cannot support cheaply, and this is a known, accepted tradeoff, not an oversight.

## Rationale

The reproduced skip/duplicate bug is the whole reason for this reversal. A cursor anchored to a stable, monotonically increasing value (the resource's ULID, which is itself time-ordered — see the v2 spec conventions doc) does not shift under concurrent inserts the way a numeric offset does. This was the exact problem Maya predicted in June; load testing just made it concrete enough to act on.

Raising the max page size from 100 to 200 partially answers the reconciliation-workflow complaint that motivated `total_count` in the first place — a caller doing a full export needs fewer round trips even without a count.

## Alternatives considered

Keeping offset pagination but fixing the underlying query with a `WHERE id > :last_seen_id` snapshot was considered — this is functionally a cursor by another name, and the team judged it simpler to just call it that and design the API around it properly rather than bolt a cursor onto offset's query parameters.

Keeping `total_count` by running a separate, cached count query was proposed and rejected as added infrastructure for a number that becomes stale immediately in a write-heavy list anyway.

## Open questions

- Whether to expose an estimated count (clearly labeled as approximate) for the reconciliation UI cases. Not decided.
