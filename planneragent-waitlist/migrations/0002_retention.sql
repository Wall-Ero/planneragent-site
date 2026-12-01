PRAGMA foreign_keys = ON;
CREATE TABLE waitlist_campaign (
 id INTEGER PRIMARY KEY CHECK(id=1), end_at INTEGER NOT NULL,
 closed_at INTEGER, finalized_at INTEGER, key_check TEXT NOT NULL
);
CREATE TABLE waitlist_terminal_counts (
 kind TEXT NOT NULL, status TEXT NOT NULL, total INTEGER NOT NULL,
 PRIMARY KEY(kind,status)
);
CREATE TABLE waitlist_subjects_new (
 id TEXT PRIMARY KEY,
 purpose TEXT NOT NULL CHECK(purpose='single-availability-announcement'),
 consent_version TEXT, consent_at INTEGER, confirmed_at INTEGER, revoked_at INTEGER,
 confirm_hash TEXT UNIQUE, confirm_until INTEGER, revoke_hash TEXT UNIQUE,
 announcement_revoke_hash TEXT UNIQUE,
 confirmation_status TEXT NOT NULL CHECK(confirmation_status IN ('reserved','accepted','rejected','unknown')),
 confirmation_message_id TEXT, created_at INTEGER,
 suppression_hmac TEXT UNIQUE, contact_expires_at INTEGER, erased_at INTEGER
);
INSERT INTO waitlist_subjects_new(id,purpose,consent_version,consent_at,confirmed_at,revoked_at,confirm_hash,confirm_until,revoke_hash,announcement_revoke_hash,confirmation_status,confirmation_message_id,created_at)
 SELECT id,purpose,consent_version,consent_at,confirmed_at,revoked_at,confirm_hash,confirm_until,revoke_hash,announcement_revoke_hash,confirmation_status,confirmation_message_id,created_at FROM waitlist_subscribers;
CREATE TABLE waitlist_contacts_new (
 subscriber_id TEXT PRIMARY KEY REFERENCES waitlist_subjects_new(id),
 email TEXT NOT NULL UNIQUE COLLATE NOCASE
);
INSERT INTO waitlist_contacts_new SELECT id,email FROM waitlist_subscribers;
CREATE TABLE waitlist_attempts_new (
 subscriber_id TEXT PRIMARY KEY REFERENCES waitlist_subjects_new(id),
 campaign TEXT NOT NULL CHECK(campaign='availability-v1'),
 status TEXT NOT NULL CHECK(status IN ('reserved','accepted','delivered','rejected','failed','unknown','cancelled')),
 reserved_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, provider_message_id TEXT
);
INSERT INTO waitlist_attempts_new SELECT * FROM waitlist_announcement_attempts;
CREATE TABLE waitlist_events_new (
 id TEXT PRIMARY KEY, subscriber_id TEXT NOT NULL REFERENCES waitlist_subjects_new(id),
 kind TEXT NOT NULL, status TEXT NOT NULL, at INTEGER NOT NULL,
 provider_message_id TEXT, note TEXT
);
-- Remove legacy free text, preserving delivery states and unique reservations.
INSERT INTO waitlist_events_new SELECT id,subscriber_id,kind,status,at,provider_message_id,NULL FROM waitlist_delivery_events;
DROP TABLE waitlist_delivery_events;
DROP TABLE waitlist_announcement_attempts;
DROP TABLE waitlist_subscribers;
ALTER TABLE waitlist_subjects_new RENAME TO waitlist_subscribers;
ALTER TABLE waitlist_contacts_new RENAME TO waitlist_contacts;
ALTER TABLE waitlist_attempts_new RENAME TO waitlist_announcement_attempts;
ALTER TABLE waitlist_events_new RENAME TO waitlist_delivery_events;
CREATE INDEX waitlist_contact_expiry ON waitlist_subscribers(contact_expires_at);
CREATE INDEX waitlist_confirmed ON waitlist_subscribers(confirmed_at,revoked_at);
CREATE INDEX waitlist_event_subject ON waitlist_delivery_events(subscriber_id);
