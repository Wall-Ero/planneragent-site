-- Apply on a dedicated SQLite migration connection outside an existing transaction.
-- On error, the migration caller must roll back and close the connection.
-- Rebuild the registered permission and decision domains without rewriting their child tables.
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;

CREATE TABLE oir_platform_permissions_new (
  platform_permission_id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (code IN ('VIEW_COCKPIT', 'UPLOAD_DATA', 'INTRODUCE_DOCUMENTARY_EVIDENCE', 'MANAGE_PROFILE', 'SELECT_COMPANY', 'REQUEST_ROLE_CONFIRMATION')),
  description TEXT NOT NULL
);

INSERT INTO oir_platform_permissions_new (platform_permission_id, code, description)
  SELECT platform_permission_id, code, description FROM oir_platform_permissions;
DROP TABLE oir_platform_permissions;
ALTER TABLE oir_platform_permissions_new RENAME TO oir_platform_permissions;

CREATE TABLE oir_authorization_decisions_new (
  authorization_decision_id TEXT PRIMARY KEY,
  permission TEXT NOT NULL CHECK (permission IN ('VIEW_COCKPIT', 'UPLOAD_DATA', 'INTRODUCE_DOCUMENTARY_EVIDENCE', 'MANAGE_PROFILE', 'SELECT_COMPANY', 'REQUEST_ROLE_CONFIRMATION')),
  decision TEXT NOT NULL CHECK (decision IN ('ADMITTED', 'DENIED')),
  principal_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  membership_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  resource TEXT NOT NULL,
  purpose TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  reason_codes_json TEXT NOT NULL,
  CHECK (expires_at > issued_at),
  FOREIGN KEY (session_id, principal_id) REFERENCES oir_server_sessions(session_id, principal_id),
  FOREIGN KEY (membership_id, principal_id, company_id) REFERENCES oir_organization_memberships(membership_id, principal_id, company_id),
  FOREIGN KEY (tenant_id, company_id) REFERENCES oir_tenant_company_ownership(tenant_id, company_id)
);

INSERT INTO oir_authorization_decisions_new (
  authorization_decision_id, permission, decision, principal_id, session_id, membership_id,
  tenant_id, company_id, resource, purpose, policy_version, issued_at, expires_at, reason_codes_json
) SELECT authorization_decision_id, permission, decision, principal_id, session_id, membership_id,
  tenant_id, company_id, resource, purpose, policy_version, issued_at, expires_at, reason_codes_json
  FROM oir_authorization_decisions;
DROP TABLE oir_authorization_decisions;
ALTER TABLE oir_authorization_decisions_new RENAME TO oir_authorization_decisions;

CREATE TRIGGER oir_authorization_decisions_no_update
BEFORE UPDATE ON oir_authorization_decisions
BEGIN
  SELECT RAISE(ABORT, 'OIR_AUTHORIZATION_DECISION_IMMUTABLE');
END;

CREATE TRIGGER oir_authorization_decisions_no_delete
BEFORE DELETE ON oir_authorization_decisions
BEGIN
  SELECT RAISE(ABORT, 'OIR_AUTHORIZATION_DECISION_IMMUTABLE');
END;

CREATE TABLE oir_documentary_policies (
  tenant_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  resource TEXT NOT NULL CHECK (length(resource) > 0),
  purpose TEXT NOT NULL CHECK (length(purpose) > 0),
  policy_version TEXT NOT NULL CHECK (length(policy_version) > 0),
  validity_ms INTEGER NOT NULL CHECK (validity_ms > 0),
  allow_xlsx INTEGER NOT NULL CHECK (allow_xlsx IN (0, 1)),
  allow_user_statement INTEGER NOT NULL CHECK (allow_user_statement IN (0, 1)),
  PRIMARY KEY (tenant_id, company_id, resource, purpose),
  FOREIGN KEY (tenant_id, company_id) REFERENCES oir_tenant_company_ownership(tenant_id, company_id)
) STRICT;

CREATE TABLE oir_documentary_requests (
  request_id TEXT PRIMARY KEY NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES oir_tenants(tenant_id),
  logical_key TEXT NOT NULL CHECK (length(logical_key) > 0),
  binding_digest TEXT NOT NULL,
  binding_json TEXT NOT NULL CHECK (json_valid(binding_json)),
  policy_fingerprint TEXT NOT NULL,
  UNIQUE (tenant_id, logical_key),
  UNIQUE (request_id, binding_digest)
) STRICT;

CREATE TABLE oir_documentary_decision_bindings (
  decision_id TEXT PRIMARY KEY NOT NULL REFERENCES oir_authorization_decisions(authorization_decision_id),
  request_id TEXT NOT NULL,
  binding_digest TEXT NOT NULL,
  UNIQUE (decision_id, request_id),
  FOREIGN KEY (request_id, binding_digest) REFERENCES oir_documentary_requests(request_id, binding_digest)
) STRICT;

CREATE TABLE oir_documentary_claims (
  request_id TEXT PRIMARY KEY NOT NULL,
  decision_id TEXT NOT NULL UNIQUE,
  claimed_at TEXT NOT NULL,
  FOREIGN KEY (decision_id, request_id) REFERENCES oir_documentary_decision_bindings(decision_id, request_id)
) STRICT;

CREATE TRIGGER oir_documentary_request_no_replacement
BEFORE INSERT ON oir_documentary_requests
WHEN EXISTS (SELECT 1 FROM oir_documentary_requests WHERE (request_id = NEW.request_id OR (tenant_id = NEW.tenant_id AND logical_key = NEW.logical_key)))
BEGIN
  SELECT RAISE(ABORT, 'OIR_DOCUMENTARY_REQUEST_IMMUTABLE');
END;

CREATE TRIGGER oir_documentary_request_no_update
BEFORE UPDATE ON oir_documentary_requests
BEGIN
  SELECT RAISE(ABORT, 'OIR_DOCUMENTARY_REQUEST_IMMUTABLE');
END;

CREATE TRIGGER oir_documentary_request_no_delete
BEFORE DELETE ON oir_documentary_requests
BEGIN
  SELECT RAISE(ABORT, 'OIR_DOCUMENTARY_REQUEST_IMMUTABLE');
END;

CREATE TRIGGER oir_documentary_decision_binding_no_replacement
BEFORE INSERT ON oir_documentary_decision_bindings
WHEN EXISTS (SELECT 1 FROM oir_documentary_decision_bindings WHERE decision_id = NEW.decision_id)
BEGIN
  SELECT RAISE(ABORT, 'OIR_DOCUMENTARY_DECISION_BINDING_IMMUTABLE');
END;

CREATE TRIGGER oir_documentary_decision_binding_no_update
BEFORE UPDATE ON oir_documentary_decision_bindings
BEGIN
  SELECT RAISE(ABORT, 'OIR_DOCUMENTARY_DECISION_BINDING_IMMUTABLE');
END;

CREATE TRIGGER oir_documentary_decision_binding_no_delete
BEFORE DELETE ON oir_documentary_decision_bindings
BEGIN
  SELECT RAISE(ABORT, 'OIR_DOCUMENTARY_DECISION_BINDING_IMMUTABLE');
END;

CREATE TRIGGER oir_documentary_claim_no_replacement
BEFORE INSERT ON oir_documentary_claims
WHEN EXISTS (SELECT 1 FROM oir_documentary_claims WHERE (request_id = NEW.request_id OR decision_id = NEW.decision_id))
BEGIN
  SELECT RAISE(ABORT, 'OIR_DOCUMENTARY_CLAIM_IMMUTABLE');
END;

CREATE TRIGGER oir_documentary_claim_no_update
BEFORE UPDATE ON oir_documentary_claims
BEGIN
  SELECT RAISE(ABORT, 'OIR_DOCUMENTARY_CLAIM_IMMUTABLE');
END;

CREATE TRIGGER oir_documentary_claim_no_delete
BEFORE DELETE ON oir_documentary_claims
BEGIN
  SELECT RAISE(ABORT, 'OIR_DOCUMENTARY_CLAIM_IMMUTABLE');
END;

-- Validate every surviving reference before committing the reconstructed schema.
CREATE TEMP TABLE oir_documentary_fk_guard (violations INTEGER CHECK (violations = 0));
INSERT OR ROLLBACK INTO oir_documentary_fk_guard
  SELECT count(*) FROM pragma_foreign_key_check;
DROP TABLE oir_documentary_fk_guard;
COMMIT;
PRAGMA foreign_keys = ON;
