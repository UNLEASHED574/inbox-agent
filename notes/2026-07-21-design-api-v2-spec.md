---
title: Design doc — Atlas v2 API spec conventions
date: 2026-07-21
type: design
project: atlas
people: [sarah-chen, maya-okonkwo, dev-patel]
tags: [spec, conventions, api-v2, resources]
status: current
---

## Context

With versioning, error format, and (for now) pagination decided, this doc pulls the cross-cutting conventions together into one reference so that the four resource specs (accounts, invoices, payments, refunds) don't each reinvent field naming, timestamp formats, and identifier shapes independently. Sarah wrote this as the reference doc that the resource specs point back to.

## Field naming

All JSON field names are **snake_case**. v1 is inconsistent — camelCase on newer endpoints, snake_case on older ones — and this has been a recurring source of partner integration bugs when they copy a request shape from the wrong doc page. v2 is snake_case everywhere, no exceptions, including nested objects.

## Timestamps

All timestamps are **RFC 3339, UTC, with a `Z` suffix** — e.g. `2026-07-21T14:30:00Z`. No local-time timestamps, no Unix epoch integers, anywhere in a v2 response. Every resource has `created_at` and `updated_at` at minimum.

## Identifiers

Every resource id is a **ULID** (Universally Unique Lexicographically Sortable Identifier), rendered as a 26-character Crockford base32 string, e.g. `01J8X7VZ3QK2N4R6T8W0Y2B4D6`. This replaces v1's incrementing integer ids on some resources and UUIDv4 on others.

ULIDs were picked over UUIDv4 for one specific reason: they are lexicographically sortable by creation time, which means a partner can sort a list of ids as strings and get chronological order for free — useful for the reconciliation workflows support keeps hearing about. UUIDv4 gives no such guarantee.

IDs are prefixed by resource type for readability in logs and support tickets: `acct_01J8X7...`, `inv_01J8X7...`, `pay_01J8X7...`, `ref_01J8X7...`. The prefix is cosmetic; the ULID portion is what's indexed.

## Resource list

Four resources ship in phase 1:

- **Accounts** (`acct_`) — the partner-facing merchant account object.
- **Invoices** (`inv_`) — billing documents issued against an account.
- **Payments** (`pay_`) — funds movement against an invoice.
- **Refunds** (`ref_`) — reversal of a payment, always scoped to a single payment.

Each resource gets its own spec page (not written yet as of this doc) following the naming, timestamp, and id conventions above.

## Nullability and optional fields

A field that can be legitimately absent is omitted from the response entirely, never sent as `null`. `null` is reserved for a field that exists on the resource type but has no value for this particular instance (e.g. `refunded_at` before a refund happens). This distinction was debated and is considered settled.

## Open questions

- Whether request bodies also require snake_case strictly, or whether the API accepts camelCase on write as a compatibility courtesy. Leaning toward strict, not yet decided.
- Idempotency keys on write endpoints — raised here, not resolved here.
