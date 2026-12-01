-- Local preparation only. Apply only after integration qualification.
CREATE TABLE waitlist_vision_invites (
 token_hash TEXT PRIMARY KEY, subscriber_id TEXT NOT NULL UNIQUE,
 verification_reference TEXT NOT NULL, verified_at INTEGER NOT NULL,
 sealed_email TEXT NOT NULL, expires_at INTEGER NOT NULL,
 code_hash TEXT UNIQUE, binding_hash TEXT, proof_until INTEGER
);
CREATE INDEX waitlist_vision_expiry ON waitlist_vision_invites(expires_at);
