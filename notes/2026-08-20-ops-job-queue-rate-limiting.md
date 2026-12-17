---
title: Internal job queue — worker concurrency and rate limiting
date: 2026-08-20
type: internal
project: internal
people: [tom-lindqvist, maya-okonkwo]
tags: [job-queue, rate-limiting, infra]
status: current
---

## Context

Unrelated to the public API. The internal background job queue (invoice generation, refund processing, email notifications) has been seeing worker starvation during month-end invoice runs, and Tom and Maya spent a day tuning it. This has no connection to the Atlas API rate-limiting decision beyond sharing the phrase "rate limit."

## Discussion

The queue's rate limiting here refers to **throttling how fast workers pull jobs off a given queue**, to avoid one job type (invoice generation) starving another (refund processing) when both spike at month end. This is a concurrency control on our own internal workers, not anything a partner or the public API sees.

New worker concurrency caps: invoice-generation workers capped at 20 concurrent, refund-processing workers capped at 10 concurrent, notification workers uncapped (they're cheap and idempotent so contention doesn't matter). These numbers came from watching queue depth graphs during the last three month-end runs, not from any capacity planning document.

Maya noted this internal throttling is completely separate from the public API's per-client rate limit (1,000 req/min) that Sarah's team is deciding separately — a partner hitting the API a lot doesn't touch this queue at all until their request results in a job being enqueued.

## Action items

- Tom: deploy the new concurrency caps and watch the next month-end run.
- Maya: no action; flagged for awareness only.
