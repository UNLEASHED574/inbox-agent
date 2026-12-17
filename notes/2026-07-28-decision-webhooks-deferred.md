---
title: Decision — webhooks deferred to phase 2
date: 2026-07-28
type: decision
project: atlas
people: [dev-patel, maya-okonkwo, sarah-chen]
tags: [webhooks, scope, phase-2, api-v2]
status: current
---

## Context

Following the partner feedback session, Maya brought a short RFC proposing webhooks be pulled into phase 1 given how consistently partners asked for them. This was the explicit scope decision that followed.

## Decision

**Webhooks are not in the Atlas v2 GA release.** They are scoped to phase 2, after GA. No webhook endpoints, event types, or delivery infrastructure ship as part of this milestone.

## Rationale

Timeline is the deciding factor, not desirability. Webhooks require delivery infrastructure — retry logic, signature verification, a subscription management endpoint, dead-letter handling — that does not exist anywhere at Lantern today. Building it properly is its own multi-week project, and folding it into the existing GA date would mean cutting something else or slipping the date.

Dev's framing, which the team agreed with: partners have a workaround today (polling), which is bad but functional. Shipping v2 without the pagination, auth, and error-format fixes has no workaround at all for those partners. The fixes with no workaround take priority over the fix with a bad workaround.

This is scope, not a judgment on the request's merit — the partner feedback session's demand signal is exactly why phase 2 now has a committed RFC to build from, rather than webhooks landing as a vague "someday."

## Alternatives considered

A minimal webhook (single event type: `payment.completed`, no subscription management, hardcoded delivery URL per account) was floated as a phase-1 compromise and rejected — Tom pointed out that "minimal" webhook infrastructure still needs the retry and signature-verification pieces to be safe to ship externally, so the scope savings were smaller than they looked.

## Open questions

- None for phase 1. Maya's RFC becomes the starting point for phase 2 planning after GA.
