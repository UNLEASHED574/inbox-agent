---
title: Atlas kickoff — scope and timeline for the v2 API redesign
date: 2026-06-02
type: meeting
project: atlas
people: [dev-patel, sarah-chen, maya-okonkwo, tom-lindqvist]
tags: [kickoff, scope, timeline, api-v2]
status: current
---

## Context

The public Lantern Platform API has been v1 since 2021. Partner complaints have converged on three things: inconsistent error shapes, no way to page through large result sets reliably, and static API keys that nobody can rotate without downtime. Dev called this kickoff to agree on what a v2 actually covers before anyone writes a line of the spec.

## Decisions

The redesign is called **Atlas**. That is the internal name only — externally it ships as `v2` of the Lantern Platform API and no marketing name is attached.

The GA target for the v2 API is **2026-12-01**. Dev picked the date off the partner renewal cycle rather than an engineering estimate, and said so out loud; we agreed to revisit it at the end of phase 1 rather than pretend it was bottom-up.

v1 stays online throughout. There is no flag day. Whatever migration looks like, it is additive first and subtractive later.

Design review runs Tuesdays. Sarah owns the review; a decision is not a decision until it has a dated note in this directory.

## Scope

Phase 1 covers the core resources only: accounts, invoices, payments, and refunds. These are the four endpoints that make up roughly 90% of partner traffic today.

Explicitly out of phase 1: webhooks, bulk export, the reporting endpoints, and anything involving the partner dashboard. Maya pushed for webhooks in phase 1 and was overruled on time grounds, not on merit.

## Open questions

- Versioning scheme — URL path or content negotiation. Nobody has a strong view yet.
- Whether auth changes as part of Atlas or ships separately afterwards.
- Whether the v2 SDKs are hand-written or generated.

## Action items

- Sarah: draft the resource model for the four phase-1 resources by 2026-06-16.
- Maya: pull traffic numbers per endpoint so scope arguments have data behind them.
- Tom: audit what the current API key system can and cannot do.
