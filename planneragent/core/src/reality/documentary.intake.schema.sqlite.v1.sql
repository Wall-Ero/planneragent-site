-- Standalone synthetic intake only. Install after the OIR SQLite migrations.
CREATE TABLE documentary_intake_reservations (
  operation_id TEXT PRIMARY KEY NOT NULL,
  scope_json TEXT NOT NULL CHECK (json_valid(scope_json)),
  domain TEXT NOT NULL
) STRICT;

CREATE TRIGGER documentary_intake_reservation_insert BEFORE INSERT ON documentary_intake_reservations
WHEN EXISTS (SELECT 1 FROM documentary_intake_reservations WHERE operation_id = NEW.operation_id)
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_RESERVATION_IMMUTABLE'); END;
CREATE TRIGGER documentary_intake_reservation_update BEFORE UPDATE ON documentary_intake_reservations
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_RESERVATION_IMMUTABLE'); END;
CREATE TRIGGER documentary_intake_reservation_delete BEFORE DELETE ON documentary_intake_reservations
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_RESERVATION_IMMUTABLE'); END;

CREATE TABLE documentary_intake_operations (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES documentary_intake_reservations(operation_id),
  scope_json TEXT NOT NULL CHECK (json_valid(scope_json)),
  domain TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  workbook BLOB NOT NULL CHECK (length(workbook) > 0),
  statement BLOB NOT NULL CHECK (length(statement) > 0),
  manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json))
) STRICT;

CREATE TABLE documentary_intake_receipts (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES documentary_intake_operations(operation_id),
  request_id TEXT NOT NULL UNIQUE,
  decision_id TEXT NOT NULL UNIQUE,
  binding_digest TEXT NOT NULL,
  admission_id TEXT NOT NULL UNIQUE,
  admitted_at TEXT NOT NULL,
  retention_id TEXT NOT NULL UNIQUE,
  retention_json TEXT NOT NULL CHECK (json_valid(retention_json)),
  FOREIGN KEY (request_id, binding_digest) REFERENCES oir_documentary_requests(request_id, binding_digest),
  FOREIGN KEY (decision_id, request_id) REFERENCES oir_documentary_decision_bindings(decision_id, request_id)
) STRICT;

CREATE TABLE documentary_intake_holds (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES documentary_intake_operations(operation_id),
  held_at TEXT NOT NULL,
  reason TEXT NOT NULL
) STRICT;

CREATE TRIGGER documentary_intake_operations_update BEFORE UPDATE ON documentary_intake_operations
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_OPERATION_IMMUTABLE'); END;
CREATE TRIGGER documentary_intake_operations_delete BEFORE DELETE ON documentary_intake_operations
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_OPERATION_IMMUTABLE'); END;
CREATE TRIGGER documentary_intake_receipts_update BEFORE UPDATE ON documentary_intake_receipts
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER documentary_intake_receipts_delete BEFORE DELETE ON documentary_intake_receipts
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_RECEIPT_IMMUTABLE'); END;
CREATE TRIGGER documentary_intake_holds_update BEFORE UPDATE ON documentary_intake_holds
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_HOLD_IMMUTABLE'); END;
CREATE TRIGGER documentary_intake_holds_delete BEFORE DELETE ON documentary_intake_holds
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_HOLD_IMMUTABLE'); END;

CREATE TRIGGER documentary_intake_operation_insert BEFORE INSERT ON documentary_intake_operations
WHEN EXISTS (SELECT 1 FROM documentary_intake_operations WHERE operation_id = NEW.operation_id)
  OR NOT EXISTS (SELECT 1 FROM documentary_intake_reservations WHERE operation_id = NEW.operation_id
    AND scope_json = NEW.scope_json AND domain = NEW.domain)
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_OPERATION_IMMUTABLE'); END;

CREATE TRIGGER documentary_intake_receipt_insert BEFORE INSERT ON documentary_intake_receipts
WHEN EXISTS (
  SELECT 1 FROM documentary_intake_receipts WHERE operation_id = NEW.operation_id OR request_id = NEW.request_id
    OR decision_id = NEW.decision_id OR admission_id = NEW.admission_id OR retention_id = NEW.retention_id
) OR EXISTS (
  SELECT 1 FROM documentary_intake_holds WHERE operation_id = NEW.operation_id
) OR NOT EXISTS (
  SELECT 1 FROM oir_documentary_requests r
  JOIN documentary_intake_operations o ON o.operation_id = r.logical_key
    AND r.tenant_id = json_extract(o.scope_json, '$.tenant_id')
  JOIN oir_documentary_claims c ON c.request_id = r.request_id
  JOIN oir_authorization_consumptions s ON s.authorization_decision_id = c.decision_id
  WHERE o.operation_id = NEW.operation_id AND c.request_id = NEW.request_id AND c.decision_id = NEW.decision_id
    AND s.lifecycle_state = 'CONSUMED' AND s.consumed_at = c.claimed_at
)
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_RECEIPT_INVALID'); END;

CREATE TRIGGER documentary_intake_hold_insert BEFORE INSERT ON documentary_intake_holds
WHEN EXISTS (SELECT 1 FROM documentary_intake_receipts WHERE operation_id = NEW.operation_id)
  OR EXISTS (SELECT 1 FROM documentary_intake_holds WHERE operation_id = NEW.operation_id)
BEGIN SELECT RAISE(ABORT, 'DOCUMENTARY_INTAKE_HOLD_INVALID'); END;
