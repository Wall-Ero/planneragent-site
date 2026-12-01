# PlannerAgent independent availability waitlist

Local implementation only. Nothing here imports, binds to, or changes Core, Gateway, identity, sessions or their databases. Hosting root MUST be `planneragent-waitlist`, with `public` as Pages output and `functions` as the sibling Pages Functions directory. Do not replace an existing Worker with this project.

## Offline verification

Node >=22.13 with `node:sqlite`; no dependencies or installation needed:

```
node --test test/runtime.test.mjs
```

Tests apply the real migration to SQLite in memory, implement the D1 interface used here and inject simulated Turnstile/Resend. Global network fetch is blocked. Tests do not prove Cloudflare deployment, actual D1 consistency, browser rendering, DNS, sender authorization or delivery.

`test/approved-source.json` records the approved HTML SHA-256. The preservation test reverses only integration additions and checks that digest, protecting the original logo, CSS, fonts and copy. `test/prepare-landing.mjs` was used once after copying the source; it refuses to modify an already integrated page. It is NOT a build step.

## API

Browser API calls require same-origin HTTPS JSON. Browser fetch uses same-origin credentials, allowing hosting-layer cookies on this origin; the application does not read cookies or use account identity. GET `/api/waitlist/config` exposes only public widget key and consent version.

- POST `/api/waitlist/subscribe`: `{email,consent:true,consent_version:"availability-v1",turnstile,website:""}`. Eligible new, duplicate, confirmed and revoked addresses get identical generic 202 bodies. Invalid input/service/abuse return generic 400/403/429/503. This prevents explicit membership disclosure, not all timing side channels.
- POST `/api/waitlist/confirm`: `{token}`. Random 256-bit capability, only SHA-256 stored, 24-hour expiry. The email links to `/confirm.html#token`; the browser removes the fragment and requires an explicit click. GET cannot confirm.
- POST `/api/waitlist/revoke`: `{token}`. Idempotent cancellation, blocks confirmation and announcements. Confirmation-email and announcement cancellation links both work. An expired pending renewal replaces its earlier confirmation/cancellation links. Revoked addresses cannot re-enroll through this API.

Pending requests send at most one confirmation per 24 hours. A new explicit request can renew an expired pending record; confirmed/revoked duplicates send nothing. Confirmation messages are separate from the single availability announcement.

Admission requires consent/version, normalized email, honeypot, server-verified Turnstile with matching hostname/action `waitlist`, and at most 5 requests per Cloudflare-observed IP/hour. Confirmation additionally allows 30 requests/IP/minute and 10 requests/token/minute. Unknown/malformed revocation attempts allow 30/IP/minute; replays after successful cancellation allow 10/subscriber/minute. Quotas are atomic, capped D1 counters, separated by endpoint and keyed scope, not Worker memory. Every HTTP 429 includes a fixed Retry-After: 3600 for subscription, 60 for confirmation/revocation (including missing trusted IP). These conservative full-window delays expose neither remaining quota nor the matched limiter. Fixed windows can admit a burst across a boundary. D1 stores keyed scope/IP/token digests; expired counters are removed on later subscription traffic. Bodies are capped at 8192 bytes. Missing `CF-Connecting-IP` is refused. A valid first withdrawal bypasses exhausted shared IP/subscription quotas: an indexed capability lookup remains necessary even during throttling. This prevents tokenless attackers sharing an IP from spending a subscriber replay quota. It does not provide blanket D1 denial-of-service protection; edge capacity limits must preserve the withdrawal lane. Consider edge WAF/rate limits for capacity protection before launch.

## Separate configuration

Never copy existing credentials. Configure fresh secrets only in the new Pages project's secret store; no values are provided here.

| Name | Type | Purpose |
| --- | --- | --- |
| WAITLIST_DB | D1 binding | New dedicated database; only local migration 0001 |
| WAITLIST_PUBLIC_ORIGIN | Variable | Exact canonical HTTPS origin, no trailing slash |
| WAITLIST_TURNSTILE_SITE_KEY | Public variable | Separate widget for this origin |
| WAITLIST_TURNSTILE_SECRET | Secret | Server widget validation |
| WAITLIST_RESEND_API_KEY | Secret | Dedicated sending key restricted to approved domain where supported |
| WAITLIST_FROM | Variable/secret | Authorized sender; no fallback |
| WAITLIST_RATE_HMAC_SECRET | Secret | New random material, >=32 characters; independent antiabuse key for subscription/confirmation/revocation |
| WAITLIST_ADMIN_TOKEN | Secret | New random material, >=32 characters; operator only |
| WAITLIST_PRIVACY_READY | Variable | Admission only: true after approving complete privacy; false does not block withdrawal |
| WAITLIST_SEND_ENABLED | Variable | true only for an approved announcement; default false |
| WAITLIST_AVAILABILITY_URL | Variable | Approved HTTPS announcement destination |

`wrangler.toml` intentionally contains invalid origin/database placeholders and disabled flags. It cannot run unchanged in production. Real secret presence has NOT been inspected. Use separate preview D1/configuration/hostname for any later authorized preview; never expose production bindings in untrusted previews.

## One-announcement operator workflow

No automatic scheduler, public broadcast, email export API or automatic retry. A restricted operator obtains eligible subscriber IDs from the dedicated D1; a later controlled client may iterate them, one request per recipient.

Operator endpoints require `Authorization: Bearer <WAITLIST_ADMIN_TOKEN>` and JSON. Never place the token in URLs, source, shell history or logs; use a secure client with credentials in memory. Cross-origin browsers are refused; command-line clients may omit Origin.

1. Leave sending disabled until message/destination, recipient selection and operation are approved.
2. POST `/api/waitlist/admin/announce` with `{subscriber_id}`. Content is fixed in `lib/runtime.mjs`; no caller-controlled recipient, subject or body. Only confirmed, non-revoked records can reserve.
3. A unique database reservation per subscriber covers the fixed campaign `availability-v1`. Concurrent/repeated calls cannot send twice. Eligibility is checked again immediately before sending. Revocation cannot recall email already handed off; a cancellation racing the final check can be too late.
4. A deterministic Resend idempotency key adds protection; application safety does not depend on provider key retention. Each reservation permits only ONE provider call, with a 10-second timeout and no automatic retry.
5. `accepted` means Resend returned an ID, NOT inbox delivery. HTTP 4xx is `rejected` except 408; network/5xx/malformed success/timeouts are `unknown`. Process/database failure may leave `reserved`, also uncertain and permanently blocked from re-send.
6. POST `/api/waitlist/admin/status` with `{subscriber_id}`. Manually investigate uncertainty against provider evidence under separate authorization. Do not delete reservations or create another campaign.
7. POST `/api/waitlist/admin/reconcile` with `{subscriber_id,status,provider_message_id?,note}`. Status: accepted/delivered/failed/unknown. Note must identify evidence without copying email bodies, tokens or credentials. Status and its audit evidence are persisted together in one D1.batch transaction; failure rolls back both. It never sends or reopens a reservation. `delivered` is an operator assertion backed by external evidence, not an automatic webhook.
8. Disable sending after the operation. Audit events/provider IDs stay in this D1. Provider-accepted-but-not-recorded cases can be reconciled. No transactional exactly-once guarantee across D1 and Resend: conservative at-most-one attempts can omit a recipient after uncertainty.

## Privacy and retention prerequisites

Complete `public/privacy.html` with controller identity/contact, final retention, processor agreements and location/transfer disclosures BEFORE enabling admission. Consent is separate, unchecked, and records purpose/version/time, confirmation and revocation. No raw tokens, full email bodies or provider errors are logged/stored. Email addresses necessarily remain in dedicated D1 for sending.

Retention targets: unconfirmed requests 7 days from creation (renewal must not extend this); confirmed requests until the announcement plus at most 30 days; identifying data after withdrawal within 30 days, with the earlier deadline prevailing. Controller identity, privacy contact and final campaign date remain TO BE COMPLETED. Minimal pseudonymized suppression evidence needs an explicit expiry. See RETENTION_PLAN.md for integrity analysis and decisions required before schema or deletion changes. No retention cleanup exists today: the current runtime retains subscriber, reservation and audit data indefinitely, apart from abuse-counter cleanup. This mismatch blocks collection-enabled staging/publication. Do not treat these targets as implemented or execute ad hoc deletion.

The landing's Google Fonts are intentionally unchanged. New browser external requests are Turnstile only; email requests are server-side. Capability pages have no external scripts/fonts, immediately remove fragments, and disable caching. Do not add analytics or query-token tracking.

## Separate publication plan — NOT executed

1. Review code/tests, approve privacy/retention/support, sender/message and abuse limits. Browser visual QA remains to be performed; the automated test verifies source preservation only.
2. Create a NEW Pages project: root `planneragent-waitlist`, no build command, output `public`, sibling `functions`. Initially do not attach a custom domain or enable broad repository auto-deployments.
3. Create NEW D1 `planneragent-waitlist`, verify its ID differs from all existing databases, replace only this project's placeholder, bind as `WAITLIST_DB`.
4. In a separately authorized operation apply ONLY `migrations/0001_waitlist.sql` to that D1. Never run Core migrations or bind POLICIES_DB.
5. Create separate Turnstile widget and Resend sending key; verify sender/domain as required. DNS changes require separate authorization. Configure the new bindings above, canonical origin and completed privacy; enable admission only when ready, leaving announcements disabled.
6. Deployment and live qualification require separate authorization. Offline tests are not production qualification. Use staging D1/keys/hostname for staging.
7. If publishing on PlannerAgent.ai conflicts with an existing hostname/route, STOP for topology review. Never overwrite Core/Gateway routes or move their domains. This implementation does not establish that the production hostname is available.
8. Rollback: disable admission/sending and restore previous landing deployment; preserve D1/reservations for reconciliation. No identity secret rotation or existing Worker changes.


## WAITLIST_SECURITY_FIX_01

Configuration is endpoint-specific: subscription/config require admission, sender, widget and rate configuration; confirmation/revocation require only canonical origin, dedicated storage, trusted client IP and the independent rate key. They do not read email/provider/widget configuration or require admission to be enabled. Admin status/reconciliation require storage/origin/admin authentication only; announcement additionally requires explicit send activation and sender configuration.

The three prior blockers are corrected and covered by positive regression tests. `QUALIFICATION.md` records the current evidence and staging limitations. In addition to the unit/integration suite, `node test/d1-atomicity-qualification.mjs` exercises actual local Miniflare/workerd D1.batch rollback, successful commit, concurrent reconciliation and missing-attempt behavior. It uses only a local temporary database and no provider calls. Cloudflare-hosted D1 and real provider behavior remain unqualified.
