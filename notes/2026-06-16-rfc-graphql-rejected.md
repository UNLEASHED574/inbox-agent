---
title: RFC — GraphQL for the v2 API (rejected)
date: 2026-06-16
type: decision
project: atlas
people: [maya-okonkwo, sarah-chen, dev-patel, tom-lindqvist]
tags: [graphql, rest, architecture, api-v2]
status: current
---

## Context

Maya wrote an RFC proposing that Atlas ship a GraphQL endpoint instead of a second REST version. The argument was that most partner pain — overfetching on the invoice list, three round trips to render a payment detail view — is a shape problem that REST versioning does not solve.

The RFC was discussed at the 2026-06-16 design review and put to a decision the same day rather than being left to drift.

## Decision

**GraphQL is rejected for Atlas.** The v2 API is REST, as v1 was. This is a decision about Atlas specifically, not a permanent position on GraphQL at Lantern.

## Rationale

Three reasons, in the order they were weighted:

Partner tooling. Our largest integrators are finance systems with code-generation pipelines built around OpenAPI. A GraphQL endpoint would be a second integration path for them, not a replacement, so we would be maintaining both anyway.

Caching. The invoice list is the hottest endpoint we have and it is cacheable today at the CDN on URL alone. A single POST endpoint gives that up, and nobody on the team has operated persisted queries at this traffic level.

Operational burden. Tom's point, and the one that ended the discussion: query-cost limiting on an open GraphQL endpoint is a project in itself, and we would be shipping it at the same time as a new auth system.

## Alternatives considered

A GraphQL gateway in front of the REST v2 endpoints was raised as a compromise and also rejected for phase 1 — it adds the operational surface without removing the REST work.

Sparse fieldsets on REST list endpoints were raised as the cheap 80% of the overfetching win. This was not decided here; it went back into the spec draft as an open item.

## Open questions

- Whether sparse fieldsets make it into phase 1 or wait.
- Whether to revisit GraphQL after GA, given the RFC's caching analysis holds up.
