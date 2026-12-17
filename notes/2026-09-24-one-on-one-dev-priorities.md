---
title: 1:1 with Dev — GA date slips, SDK scope trimmed
date: 2026-09-24
type: one-on-one
project: internal
people: [dev-patel]
tags: [one-on-one, ga-date, sdk, priorities]
status: current
---

## Context

Regular 1:1 with Dev, right after his check-in with leadership on GA timing that the September 22 status note flagged as pending.

## Discussion

The GA date is moving. Dev confirmed the original **2026-12-01** target (set at kickoff, off the partner renewal cycle) is **slipping to 2027-01-15**. Reasons he gave: the Python SDK hasn't started and leadership doesn't want to announce GA without both committed SDKs ready, and separately the partner-communication sequencing for the auth migration needs more runway than initially estimated to avoid a repeat of past migrations where partners felt ambushed.

To make the new date more comfortable, Dev is trimming SDK scope for the *GA announcement specifically*: **TypeScript ships at GA; Python follows within the same month but is not a GA blocker.** This is narrower than the September 1 SDK decision, which committed to both languages "at GA" without distinguishing announcement-day from same-month — Dev's call is that holding the whole announcement hostage to Python parity isn't worth another slip.

He was explicit that this is his call to make and take to the team formally, not something decided in this 1:1 — I should expect a proper note once it's confirmed with Sarah and Maya, but wanted to give me a heads up given downstream planning implications.

Also discussed: whether the deprecation policy's sunset date (2027-06-30, set as GA + six months against the old December target) moves too. Dev's instinct is yes, it should still be six months from whatever the real GA date turns out to be, but he hasn't done that math yet or run it by Sarah, who owns that decision.

## Action items

- Dev: formalize the new GA date and revised SDK sequencing with the team.
- Dev: revisit the v1 sunset date math with Sarah once GA is confirmed.
