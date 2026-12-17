---
title: Notes — integrating with Meridian Payments' partner API
date: 2026-09-10
type: meeting
project: meridian
people: [maya-okonkwo, tom-lindqvist]
tags: [meridian, third-party-api, integration, versioning, pagination, auth]
status: current
---

## Context

Unrelated to Atlas. Lantern is integrating *against* Meridian Payments' API as a downstream settlement provider — this is a third-party API we consume, not anything we are building or deciding. Maya and Tom spent the week getting the integration working and this is a working note on how Meridian's API is shaped, for whoever picks up the integration next.

## How Meridian's API is versioned

Meridian versions via the `Accept` header — `Accept: application/vnd.meridian.v3+json` — not a URL path segment. This is the opposite of the URL path versioning Lantern chose for Atlas v2; don't confuse the two when reading integration code that talks to both APIs in the same service.

## How Meridian's API is paginated

Meridian's list endpoints use classic **offset pagination**: `offset` and `limit` query parameters, with a `total` count in the response envelope. There is no cursor option. This is the same shape Lantern's own June pagination design briefly used before the August reversal to cursor-based paging — Meridian simply never moved off it.

## How Meridian's API handles auth

Meridian issues **static API keys** with no expiry and no OAuth2 flow, passed as `Authorization: ApiKey <key>`. Keys are provisioned per environment (sandbox/production) through their partner dashboard, manually, with no rotation self-service — similar to Lantern's own pre-Atlas v1 auth, which is a little awkward given Atlas is moving away from exactly this pattern while we integrate against a partner still using it.

## Integration notes

Tom set up sandbox credentials and confirmed basic settlement-status polling works. Maya flagged that without webhooks (Meridian doesn't have them either) we're back to polling on our side too, same tradeoff partners raised about our own API in the July feedback session — a bit of an irony not lost on either of them.

## Action items

- Tom: get production credentials provisioned once the integration passes sandbox testing.
- Maya: document the polling interval and backoff behavior once tuned.
