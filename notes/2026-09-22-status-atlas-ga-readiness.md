---
title: Status — Atlas GA readiness
date: 2026-09-22
type: status
project: atlas
people: [dev-patel, sarah-chen, maya-okonkwo, tom-lindqvist]
tags: [status, ga-readiness, api-v2]
status: current
---

## Context

Rolled-up status check ahead of the GA push, covering what's actually shipped vs. what's still open across every decision made so far.

## Shipped / working in staging

Cursor pagination is implemented on all four list endpoints and passing the load test that originally caught the offset bug in August.

`application/problem+json` error responses are implemented across all four resources.

URL path versioning (`/v2/...`) is live in staging alongside v1 routes, confirmed not to interfere with each other.

OAuth2 client-credentials auth, including the `/oauth/token` endpoint and the dual-accept window against static keys, is deployed to staging and being tested against a handful of internal service accounts before any partner sees it.

Rate limiting (1,000/min, 100/s burst) is implemented at the gateway layer with the documented headers.

The v1 deprecation headers (`Deprecation`, `Sunset`) are live on v1 staging responses.

Idempotency-Key handling on POST endpoints is implemented for payments and invoices; refunds is in progress, pending the open question from the September 15 design review on whether it's required there.

## Still open

The TypeScript SDK generation pipeline is running against the OpenAPI spec and producing a working client; Python generation has not started.

Partner communication for the auth migration (the three-touchpoint plan from the migration design doc) has not gone out yet — nothing goes out until a confirmed GA date exists, and per kickoff that date is meant to be revisited at the end of phase 1.

The v1 sunset date communication is blocked on the same GA-date confirmation, since the sunset policy is defined relative to GA.

No partner-facing docs have been published yet for any v2 endpoint; documentation work has not formally started.

## Discussion

Overall the core decisions are implemented and passing internal testing; what's left is mostly SDK completion, external communication, and documentation — none of which can proceed confidently until GA timing is settled, which is the subject of Dev's separate check-in with leadership this week.
