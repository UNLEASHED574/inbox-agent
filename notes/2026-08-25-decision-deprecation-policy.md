---
title: Decision — v1 deprecation and sunset policy
date: 2026-08-25
type: decision
project: atlas
people: [dev-patel, sarah-chen, maya-okonkwo]
tags: [deprecation, sunset, v1, api-v2]
status: current
---

## Context

With v2's shape largely settled, this decision covers what happens to v1 after v2 ships — kickoff decided v1 stays online at GA with no flag day, but didn't set an end date.

## Decision

Lantern commits to **six months notice** before sunsetting any API version. For v1 specifically, the sunset date is **2027-06-30** — six months after the (at-the-time-of-this-decision) 2026-12-01 GA target for v2, per the standard notice policy.

Starting at GA, every v1 response carries a `Deprecation: true` header and a `Sunset: Mon, 30 Jun 2027 00:00:00 GMT` header (per RFC 8594 format), so partners' own tooling can detect the deprecation programmatically rather than relying on someone reading an email.

After 2027-06-30, v1 endpoints return `410 Gone` with a `problem+json` body pointing to v2 migration docs. There is no extension mechanism — a partner who has not migrated by the sunset date loses access, full stop.

## Rationale

Six months matches or exceeds what comparable API vendors commit to, and gives partners a full budgeting cycle to schedule the migration work rather than treating it as urgent from day one.

Header-based deprecation signaling (rather than only an email announcement) was Maya's suggestion, on the grounds that emails get lost or land on the wrong person, but a header shows up in any partner's own request logging the day it starts appearing.

The six-month clock starting at GA rather than at this decision date was deliberate — starting it early would effectively be threatening a sunset before v2 even exists to migrate to.

## Alternatives considered

An indefinite-support commitment for v1 (no sunset at all) was considered, mainly to avoid partner migration friction, but rejected — maintaining two full API versions indefinitely was judged an unsustainable ongoing engineering cost, and the six-month notice is deemed sufficient runway.

## Open questions

- If the GA date moves, whether the sunset date moves with it (maintaining the six-month gap) or stays fixed. Not yet decided; will need revisiting if GA slips.
