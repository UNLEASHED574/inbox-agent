---
title: Security review — current API key system
date: 2026-08-04
type: meeting
project: atlas
people: [tom-lindqvist, sarah-chen, dev-patel]
tags: [auth, security-review, api-keys]
status: current
---

## Context

Tom's audit from the kickoff action item, presented formally so the findings are on record before the auth decision gets made. This is the input to that decision, not the decision itself.

## Findings

API keys in v1 are **static, opaque strings, issued once and never expiring**. There is no rotation mechanism — a partner who wants a new key has to file a support ticket, and the old key keeps working until someone manually revokes it, which in practice sometimes doesn't happen.

Keys carry **no scoping**. Any valid key can call any endpoint, including ones the partner has never used and may not know exist. Tom found at least six partner keys that have successfully called endpoints outside what that partner's contract covers, apparently by accident (the client library's base config auto-attaches every route).

Keys are transmitted as a custom header (`X-Lantern-Key`), not `Authorization`, which means they show up unredacted in some partners' own request logs and at least one third-party API gateway's default logging config — Tom found evidence of this in a support ticket where a partner pasted a raw key into a bug report.

There is no audit trail of which key made which call beyond raw access logs, which are not retained long enough to be useful for a real incident investigation.

## Discussion

Tom's recommendation is a move to OAuth2 client credentials with scoped access tokens, standard `Authorization: Bearer` header, and short-lived tokens so a leaked token has a small blast radius. Sarah agreed this should be a v2 launch requirement, not a phase 2 nice-to-have, given the header-leakage finding specifically.

Dev asked about migration cost for partners already integrated on static keys. Tom said a dual-accept window is standard practice and he'd design one for the decision writeup.

## Action items

- Tom: write the auth decision doc with a concrete scheme and a migration plan.
- Sarah: review the decision doc before it goes to the team.
