---
title: Standup notes, week 24
date: 2026-06-09
type: status
project: atlas
people: [dev-patel, sarah-chen, maya-okonkwo]
tags: [standup, status]
status: current
---

## Context

Rolled-up standup notes for the week. Nothing here is a decision; it is a record of who was on what.

## Discussion

Sarah spent most of the week on the resource model draft. The account and invoice shapes are settled enough to review; payments is harder because the v1 payment object has eleven fields that exist only for one partner's 2022 integration and nobody can find who owns them now.

Maya pulled the endpoint traffic numbers Dev asked for at kickoff. Invoices list is far and away the hottest endpoint, followed by payments list. Both are list endpoints, which is why paging keeps coming up.

Tom is still going through the API key audit and has not reported back.

Dev flagged that the partner feedback session needs scheduling before the spec locks, otherwise we will be defending decisions instead of collecting requirements.

## Action items

- Sarah: circulate the resource model draft ahead of next Tuesday's review.
- Dev: get the partner feedback session on the calendar for July.
- Maya: chase down ownership of the legacy payment fields.
