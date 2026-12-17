---
title: Decision — error response format (RFC 9457)
date: 2026-07-07
type: decision
project: atlas
people: [sarah-chen, maya-okonkwo]
tags: [errors, api-v2, spec]
status: current
---

## Context

v1 has three different error shapes depending on which part of the codebase generated the response: a bare `{"error": "message"}` from the old framework, a `{"code", "message"}` pair from the newer handlers, and unstructured 500 text from anything that escapes both. Partners have to write three parsers to handle errors consistently, which is one of the three original complaints from kickoff.

## Decision

v2 error responses use **RFC 9457** (`application/problem+json`), the IETF "Problem Details for HTTP APIs" format.

Every error response has this shape:

```json
{
  "type": "https://docs.lantern.dev/errors/invalid-request",
  "title": "Invalid request",
  "status": 400,
  "detail": "The `amount` field must be a positive integer.",
  "instance": "/v2/payments",
  "errors": [
    { "field": "amount", "message": "must be a positive integer" }
  ]
}
```

`type`, `title`, `status`, `detail`, and `instance` are the standard RFC 9457 fields. `errors` is a Lantern extension, an array of field-level problems, present only on validation errors (422).

The content type on every error response is `application/problem+json`, not `application/json`.

## Rationale

RFC 9457 is a real IETF standard, which means several partners already have client-side handling for it from other vendors. Standardizing on it costs us nothing and saves partners a bespoke parser.

The `type` URL doubles as documentation — pointing `type` at a real docs page per error class was Maya's suggestion and was adopted without much debate.

## Alternatives considered

A bespoke `{"error_code", "message", "details"}` shape (closer to v1's newer handlers) was considered and rejected mainly because it offers no advantage over the standard and would still require a bespoke parser on the partner side.

## Open questions

- Whether rate-limit errors (429) get their own `type` per limit category or one generic one. Left to the rate-limiting decision.
