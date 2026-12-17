---
title: Partner feedback session — v2 requirements
date: 2026-07-23
type: meeting
project: atlas
people: [dev-patel, maya-okonkwo, sarah-chen]
tags: [partner-feedback, requirements, webhooks, bulk-export]
status: current
---

## Context

The session Dev promised at kickoff, finally scheduled. Five partner engineering leads joined, representing roughly 60% of current API volume. Goal was to collect requirements, not commit to anything.

## Discussion

The single most repeated request, from four of the five partners, was **webhooks** — specifically for payment status changes and refund completion. All four currently poll the payments list endpoint on a timer, some as often as every 30 seconds, purely to detect state changes.

Second most common: **bulk export**, mainly for reconciliation. One partner described building their own paging loop against the invoice list every night to reconstruct a full account snapshot, which is exactly the kind of usage the offset pagination scheme was designed to support acceptably, if not well.

Two partners asked about GraphQL specifically, apparently having seen it on our public roadmap doc at some point. Told them it was evaluated and is not part of Atlas; no pushback.

Rate limits came up once, from the partner with the polling workaround — they've been throttled on v1 during incident replays and want predictable, documented limits rather than the current undocumented behavior.

No partner raised the auth/API key situation directly, though two mentioned "credential rotation" in the context of their own compliance audits.

## Action items

- Maya: write up the webhooks requirement as an RFC for phase 2 scoping.
- Dev: loop bulk export into the phase 2 backlog alongside webhooks.
- Sarah: factor the rate-limit predictability ask into the upcoming rate-limiting review.
