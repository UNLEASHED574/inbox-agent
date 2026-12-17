---
title: Design doc — auth migration from static keys to OAuth2
date: 2026-08-13
type: design
project: atlas
people: [tom-lindqvist, sarah-chen, maya-okonkwo]
tags: [auth, oauth2, migration, api-v2]
status: current
---

## Context

Tom's detailed design for migrating partners from v1 static API keys to the OAuth2 client-credentials scheme decided on 2026-08-06. This doc covers the mechanics; the decision doc covers the "what" and "why."

## Dual-accept window

Between GA and 2027-03-31, the API accepts **both** authentication methods simultaneously on every endpoint: a valid `X-Lantern-Key` static key, or a valid `Authorization: Bearer` OAuth2 token. A request with neither is rejected with a 401 regardless of date. A request with both present uses the bearer token and ignores the static key, so partners can test the new flow without removing the old one.

## Token endpoint

A new, unversioned endpoint `/oauth/token` accepts the client credentials grant: `grant_type=client_credentials`, `client_id`, `client_secret`, and an optional `scope` parameter to request a subset of the client's provisioned scopes. It returns a bearer access token, its lifetime in seconds, and the granted scope list. Access tokens are valid for **1 hour**; there is no refresh token, per the open question in the decision doc — a client simply requests a new token when the old one expires, which is cheap enough at our call volumes not to matter.

## Key-to-client mapping

Every existing v1 static key is migrated to a corresponding OAuth2 client record with a generated `client_id` and `client_secret`, provisioned with scopes matching that key's historical usage pattern from the access logs Tom pulled during the security review — not a blanket all-scopes grant, which would defeat the purpose of scoping. Partners are notified of their new credentials by email and can request a scope adjustment if the auto-derived set is wrong.

## Rollback plan

If the OAuth2 token endpoint has a severe incident during the dual-accept window, static keys remain fully functional as a fallback — this is the entire point of the window being dual-accept rather than a hard cutover. No partner traffic is at risk from an `/oauth/token` outage during migration. After 2027-03-31, this fallback no longer exists, which is why the decision doc's cutoff date is treated as firm rather than aspirational.

## Communication plan

Partners are notified at three points: GA (new option available), 2027-01-01 (60-day reminder), and 2027-03-01 (30-day final reminder). Partners still on static keys at 2027-03-15 get a direct outreach from support, not just an automated email.

## Open questions

- Whether to build a self-service scope-adjustment UI or handle it via support ticket for phase 1. Leaning support ticket given expected low volume.
