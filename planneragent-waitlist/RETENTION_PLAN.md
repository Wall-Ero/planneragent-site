> Historical preparation document: the retention code now exists. Current qualification and unresolved collection gates are recorded in staging/vision-03/README.md. This historical text does not authorize collection.

# Retention preparation � decision required

No schema or deletion procedure changed. This is not a purge authorization. Collection must remain disabled pending implementation.

## Required policy

- Unconfirmed: created_at + 7 days, never extended by renewal; token expiry remains 24 hours.
- Confirmed: at most 30 days from queued announcement, withdrawal or campaign closure, whichever applies first.
- Revoked: erase identifying data within revoked_at + 30 days. Earlier applicable deadlines prevail.
- Minimal pseudonymized suppression: proposed keyed HMAC of normalized email, campaign scope and expiry only. No raw email, capability hashes, provider IDs or free-text notes. Proposed expiry: approved campaign closure + maximum 30 days, after irreversible closure of admission and sending. A concrete expiry date must be approved before collection. Pseudonymization is not anonymization.

Controller identity: TO BE COMPLETED. Privacy contact: TO BE COMPLETED. Final campaign date: TO BE COMPLETED.

## Integrity, audit and external references

0001_waitlist.sql requires unique NOT NULL email and token hashes. announcement_attempts and delivery_events reference subscribers.id without cascade. Parent deletion fails under foreign keys; deleting children first destroys audit and the unique send reservation. Setting identifiers to NULL violates the schema. Recreating an erased address gets a new subscriber ID and provider idempotency key, allowing a repeat send.

Runtime suppresses duplicate/revoked email addresses; renewal changes consent_at and tokens but preserves created_at. Announcement attempts use subscriber_id PRIMARY KEY, including reserved/unknown and reconciled failed attempts. A crash can leave reserved after provider acceptance. Neither reserved nor unknown can be treated as proof of non-delivery or reopened. Confirmation renewal also leaves historical delivery evidence requiring review.

Provider references exist in confirmation_message_id, announcement attempts and delivery events. Resend has separate recipient/delivery records. Historical audit notes were free text. Current reconciliation stores only an enumerated evidence reason in the existing note column. Capability hashes remain linkable. UUIDs/timestamps cannot be assumed anonymous while external mappings remain. No external webhook or database FK is implemented; provider retention, exports, support copies, access logs and backups require an operational inventory. No remote data inspected.

## Stop before schema/deletion changes

Approve authoritative announcement/closure timestamps, including recipients never attempted or uncertain, an irreversible campaign closure mechanism, suppression expiry/key custody/rotation and repeat-registration policy after expiry. Approve how durable no-resend evidence survives identity erasure/recreation while reconciliation remains possible without retaining identifiers beyond deadlines. Define removal of provider references and free-text notes and external provider deletion/evidence requirements. Uncertainty does not authorize indefinite retention or deletion of the only reservation; if these requirements cannot coexist, keep collection disabled and resolve the design.

Later implementation needs a reviewed migration, transactional identity separation/suppression lookup, admission/send expiry enforcement, bounded cleanup with alerts, provider/backup handling and tests covering foreign keys, renewal, revocation deadlines, races, uncertain-send reconciliation and prevention of re-send after erasure. No destructive SQL or cleanup job is supplied here.


## Delivery write safeguards

The announcement reservation and queued-at contact deadline are written within one D1 batch. Dispatch rechecks contact and campaign eligibility with fresh time. Provider-result and reconciliation writes enforce the earlier contact or campaign evidence deadline and finalized state, and require a remaining contact. Expired or erased subjects are not repopulated with provider IDs or events. Finalization retains the existing aggregate counts, including uncertain reservations. The scheduled deletion mechanism and hosted verification remain separate work.
