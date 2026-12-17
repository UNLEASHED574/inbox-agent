---
title: Design review — pagination for v2 list endpoints (offset)
date: 2026-06-23
type: design
project: atlas
people: [sarah-chen, maya-okonkwo, dev-patel]
tags: [pagination, list-endpoints, api-v2]
status: superseded
superseded_by: 2026-08-11-decision-pagination-cursor.md
---

## Context

Every phase-1 resource has a list endpoint, and v1's paging is a mess: `offset` and `count` on invoices, `page` and `size` on payments, and nothing at all on refunds. This review was to pick one scheme and apply it everywhere in v2.

> **Superseded.** The offset scheme decided here was replaced by cursor pagination on 2026-08-11. This note is kept because the reasoning below is what the later reversal argues against.

## Decision

v2 list endpoints use **offset pagination**. Two query parameters, identical on every list endpoint:

- `page` — 1-indexed page number, default `1`
- `per_page` — page size, default `50`, maximum `100`

Responses carry a `meta` object with `total_count`, `page`, `per_page`, and `total_pages`.

## Rationale

Offset paging is what partners already write against, in both v1 dialects. It is trivially explainable in the docs and trivially testable.

`total_count` is the deciding factor. Two of the three largest partners render "showing 1–50 of 4,812" in their own UIs, and a scheme without a total means they either lose the count or make a second request for it.

Jumping to an arbitrary page is free. Support has asked for this repeatedly when walking partners through a reconciliation problem.

## Alternatives considered

Cursor pagination was raised by Maya, who pointed out that offset paging over a table with concurrent inserts can return duplicate or skipped rows between pages. Sarah acknowledged the problem and judged it acceptable for phase 1 on the grounds that invoice write rates are low. This judgement is what the August reversal revisits.

Keyset pagination on `created_at` was discussed briefly and dropped as a special case of the cursor approach.

## Open questions

- Whether `per_page` maximum of 100 is too low for the reconciliation use case.
- What `total_count` should do on endpoints where counting is expensive.
