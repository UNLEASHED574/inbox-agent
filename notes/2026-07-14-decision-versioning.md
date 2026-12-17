---
title: Decision — URL path versioning
date: 2026-07-14
type: decision
project: atlas
people: [sarah-chen, dev-patel, maya-okonkwo]
tags: [versioning, api-v2, spec]
status: current
---

## Context

Open question since kickoff: how does a partner say which version of the API they want. Two live candidates going into this review — a version segment in the URL path, or content negotiation via the `Accept` header.

## Decision

v2 uses **URL path versioning**: `/v2/invoices`, `/v2/payments`, etc. The version segment is the first path component after the host.

There is no default version. A request to a path with no version segment (i.e. the old unversioned v1 routes) continues to be served as v1 indefinitely; it is not an alias for "latest."

## Rationale

Path versioning is visible in every log line, every curl command in a support ticket, and every partner's hardcoded base URL. Debugging "which version is this partner actually hitting" is a `grep`, not an inspection of request headers that may or may not have been logged.

It also matches what most of our partners' own client generators expect out of the box — OpenAPI tooling assumes the version is part of the server URL, not a header value.

## Alternatives considered

`Accept: application/vnd.lantern.v2+json` header-based versioning was the other candidate. Sarah argued for it on the grounds that it is the more "correct" REST approach and avoids having the version leak into resource identity. She was overruled — Dev's point was that support tooling and partner debugging matter more here than idiomatic purity, and logging visibility settled it. Sarah's objection is noted here because it may resurface if we ever do a v3.

## Open questions

- None outstanding; this decision is final for Atlas.
