---
title: Decision — SDK scope for v2 GA
date: 2026-09-01
type: decision
project: atlas
people: [dev-patel, maya-okonkwo, sarah-chen]
tags: [sdk, openapi, api-v2]
status: current
---

## Context

v1 has a hand-written TypeScript SDK that is perpetually a version or two behind the actual API, and no official SDK in any other language — partners in other languages hit the raw REST API directly. Open question since kickoff was whether v2 SDKs are hand-written or generated, and which languages ship at GA.

## Decision

v2 ships **generated SDKs**, produced from the OpenAPI spec that the four resource specs compile into, rather than hand-written clients. At GA, official generated SDKs are published for **TypeScript and Python only**.

Go and Ruby clients are **not officially maintained** by Lantern. If the community produces them from the public OpenAPI spec, we will link to them from the docs but will not support or version them ourselves.

## Rationale

Generation from the OpenAPI spec means the SDK cannot drift out of sync with the actual API the way the hand-written v1 TypeScript client has — a spec change regenerates the client automatically as part of the release process.

TypeScript and Python were picked by traffic: Maya's analysis of the `User-Agent` and client-library headers on current v1 traffic showed those two languages account for over 80% of programmatic API usage today, with Go, Ruby, and everything else in the long tail individually too small to justify ongoing maintenance commitment at launch.

## Alternatives considered

Shipping all four languages (TS, Python, Go, Ruby) generated at GA was considered and rejected on maintenance grounds — Dev's point was that an officially "supported" SDK implies a support commitment (bug reports, version compatibility, breaking-change communication) per language, and four languages at GA was judged more commitment than the team can honor well.

Hand-written SDKs, continuing the v1 approach, were rejected outright given the v1 SDK is the specific problem being solved here.

## Open questions

- Whether Go/Ruby get promoted to officially supported post-GA if community adoption is strong. Not decided; revisit after GA traffic data exists.
