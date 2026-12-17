---
title: v1-to-v2 migration and traffic cutover plan
date: 2026-09-08
type: meeting
project: atlas
people: [dev-patel, sarah-chen, maya-okonkwo, tom-lindqvist]
tags: [migration, cutover, v1, v2]
status: current
---

## Context

With the core v2 decisions in place (versioning, errors, pagination, auth, rate limits, deprecation policy, SDK scope), this meeting covers how partners actually move from v1 to v2 traffic-wise, distinct from the auth-specific dual-accept window already designed.

## Decision

v1 and v2 run **dual, in parallel, for six months** after v2 GA — the same six-month window as the deprecation policy's notice period, not a coincidence; Dev pointed out they should obviously be the same clock.

Migration is partner-paced, not forced. Lantern will publish migration guides and the generated SDKs but will not throttle or otherwise degrade v1 traffic during the parallel period.

Internally, we will track migration progress as **traffic cutover percentage** — the share of total request volume landing on `/v2/*` vs. unversioned v1 routes — with informal checkpoints at 10%, 50%, and 100%, tracked from GA. These are observation checkpoints for planning purposes, not partner-facing deadlines; the only partner-facing deadline is the 2027-06-30 sunset date already decided.

## Rationale

Six months matching the deprecation notice period means there's one migration timeline for partners to track, not two overlapping ones with different endpoints.

Tracking cutover percentage rather than partner count gives a truer picture of risk — a handful of high-volume partners not migrating matters more than a long tail of low-volume ones lagging.

## Open questions

- What happens if cutover is still low (under 50%) as the sunset date approaches. Not addressed here; Dev flagged it as a topic for a checkpoint meeting closer to the date.

## Action items

- Maya: build the internal dashboard tracking v1 vs v2 traffic split.
- Dev: schedule a checkpoint review once cutover data exists, tentatively around the 50% mark.
