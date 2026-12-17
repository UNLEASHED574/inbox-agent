---
title: Decision — OAuth2 client credentials for v2 auth
date: 2026-08-06
type: decision
project: atlas
people: [tom-lindqvist, sarah-chen, dev-patel]
tags: [auth, oauth2, api-v2, security]
status: current
---

## Context

Following Tom's security review of the current static-key system, this is the decision on what replaces it for v2.

## Decision

v2 authentication is **OAuth2 with the client credentials grant**. A partner exchanges a client id and client secret for a short-lived bearer access token, sent as `Authorization: Bearer <token>` on every request.

Access tokens carry **scopes**, one pair per resource: `accounts:read`, `accounts:write`, `invoices:read`, `invoices:write`, `payments:read`, `payments:write`, `refunds:read`, `refunds:write`. A partner's client credentials are provisioned with only the scopes their contract covers — this directly closes the "any key can call any endpoint" finding from the security review.

Existing v1 **static API keys continue to work until 2027-03-31**. After that date, static-key requests are rejected. This is the dual-accept window Tom proposed; the migration mechanics (the new token endpoint, key-to-client mapping) are specified separately.

## Rationale

Client credentials is the standard OAuth2 grant for server-to-server API access with no end user in the loop, which matches our usage exactly — every Atlas caller is a partner backend, not a browser or mobile app.

Short-lived tokens (the lifetime is set in the migration design doc) mean a leaked token is a small, time-boxed blast radius, directly addressing the header-leakage finding — a token in a support ticket is worthless within the hour instead of forever.

Per-resource scopes address the "no scoping" finding and let us finally answer "does this partner even have `refunds:write`" without spelunking through support history.

The 2027-03-31 cutoff was chosen to give partners a full two quarters past GA to migrate, based on Tom's estimate of how long previous forced-migration windows took at similar traffic.

## Alternatives considered

mTLS (mutual TLS certificates per partner) was raised by Tom as the more security-rigorous option but rejected on partner integration cost — most partner backends are not set up to manage client certificates, and support would be fielding TLS handshake failures instead of auth header bugs, which is a worse support burden.

Signed request HMAC (partner signs each request with a shared secret) was also considered and rejected as non-standard; OAuth2 tooling is ubiquitous, HMAC signing schemes are always bespoke.

## Open questions

- Exact access token lifetime — specified in the migration design doc, not repeated here.
- Whether refresh tokens are needed given the grant has no user session to refresh. Leaning no.
