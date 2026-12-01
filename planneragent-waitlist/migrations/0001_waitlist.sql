PRAGMA foreign_keys = ON;
CREATE TABLE waitlist_subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  purpose TEXT NOT NULL CHECK(purpose = 'single-availability-announcement'),
  consent_version TEXT NOT NULL,
  consent_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  revoked_at INTEGER,
  confirm_hash TEXT NOT NULL UNIQUE,
  confirm_until INTEGER NOT NULL,
  revoke_hash TEXT NOT NULL UNIQUE,
  announcement_revoke_hash TEXT UNIQUE,
  confirmation_status TEXT NOT NULL CHECK(confirmation_status IN ('reserved','accepted','rejected','unknown')),
  confirmation_message_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE waitlist_announcement_attempts (
  subscriber_id TEXT PRIMARY KEY REFERENCES waitlist_subscribers(id),
  campaign TEXT NOT NULL CHECK(campaign = 'availability-v1'),
  status TEXT NOT NULL CHECK(status IN ('reserved','accepted','delivered','rejected','failed','unknown','cancelled')),
  reserved_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  provider_message_id TEXT
);
CREATE TABLE waitlist_delivery_events (
  id TEXT PRIMARY KEY,
  subscriber_id TEXT NOT NULL REFERENCES waitlist_subscribers(id),
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  at INTEGER NOT NULL,
  provider_message_id TEXT,
  note TEXT
);
CREATE TABLE waitlist_rate_limits (
  bucket TEXT PRIMARY KEY,
  hits INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX waitlist_rate_expiry ON waitlist_rate_limits(expires_at);
CREATE INDEX waitlist_confirmed ON waitlist_subscribers(confirmed_at,revoked_at);
