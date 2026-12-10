import { DatabaseSync } from "node:sqlite";
import type { DocumentaryRequestBindingV1, DocumentarySourceV1 } from "../operational-identity/authorization/documentary.authorization.contracts.v1";
import type { DocumentaryAuthorizationRuntimeV1 } from "../operational-identity/authorization/documentary.authorization.runtime.v1";

export type StageScope = Parameters<DocumentaryAuthorizationRuntimeV1["register"]>[0];

export type StagedDocumentaryOperationV1 = Readonly<{
  id: string;
  scope: StageScope;
  domain: string;
  acquiredAt: string;
  workbook: Uint8Array;
  statement: Uint8Array;
  manifest: readonly DocumentarySourceV1[];
}>;

type StagedRow = {
  operation_id: string;
  scope_json: string;
  domain: string;
  acquired_at: string;
  workbook: Uint8Array;
  statement: Uint8Array;
  manifest_json: string;
};

export function openDocumentaryIntakeDatabaseV1(filename: string) {
  const db = new DatabaseSync(filename, { enableForeignKeyConstraints: true });
  db.exec("PRAGMA recursive_triggers = ON");
  return db;
}

export async function withDocumentaryIntakeWriterV1<T>(
  filename: string, action: (db: DatabaseSync) => T | Promise<T>,
): Promise<T> {
  const db = openDocumentaryIntakeDatabaseV1(filename);
  try {
    db.exec("BEGIN IMMEDIATE");
    const result = await action(db);
    db.exec("COMMIT");
    return result;
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    db.close();
  }
}

export function reserveStage(db: DatabaseSync, id: string, scope: StageScope, domain: string) {
  db.prepare("INSERT INTO documentary_intake_reservations VALUES (?, ?, ?)").run(id, JSON.stringify(scope), domain);
}

export function readReservation(db: DatabaseSync, id: string) {
  const row = db.prepare("SELECT scope_json, domain FROM documentary_intake_reservations WHERE operation_id = ?")
    .get(id) as Pick<StagedRow, "scope_json" | "domain"> | undefined;
  return row && { scope: JSON.parse(row.scope_json) as StageScope, domain: row.domain };
}

export function storeStage(db: DatabaseSync, stage: StagedDocumentaryOperationV1) {
  db.prepare("INSERT INTO documentary_intake_operations VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(stage.id, JSON.stringify(stage.scope), stage.domain, stage.acquiredAt,
      stage.workbook, stage.statement, JSON.stringify(stage.manifest));
}

export function readStage(db: DatabaseSync, id: string): StagedDocumentaryOperationV1 | undefined {
  const row = db.prepare("SELECT * FROM documentary_intake_operations WHERE operation_id = ?").get(id) as StagedRow | undefined;
  if (!row) return undefined;
  return { id: row.operation_id, scope: JSON.parse(row.scope_json) as StageScope, domain: row.domain,
    acquiredAt: row.acquired_at, workbook: row.workbook, statement: row.statement,
    manifest: JSON.parse(row.manifest_json) as readonly DocumentarySourceV1[] };
}

export function readRegisteredBinding(db: DatabaseSync, stage: StagedDocumentaryOperationV1) {
  const row = db.prepare("SELECT binding_json FROM oir_documentary_requests WHERE tenant_id = ? AND logical_key = ?")
    .get(stage.scope.tenant_id, stage.id);
  return row ? JSON.parse(String(row.binding_json)) as DocumentaryRequestBindingV1 : undefined;
}

export function readWinningDecision(db: DatabaseSync, request: string) {
  return db.prepare("SELECT decision_id FROM oir_documentary_claims WHERE request_id = ?").get(request)?.decision_id as string | undefined;
}

export function readIssuedDecision(db: DatabaseSync, request: string) {
  return db.prepare(`SELECT decision_id FROM oir_documentary_decision_bindings
    WHERE request_id = ? ORDER BY rowid LIMIT 1`).get(request)?.decision_id as string | undefined;
}

export function readIntakeStatus(db: DatabaseSync, operation: string): "ADMITTED" | "HELD" | undefined {
  if (db.prepare("SELECT 1 FROM documentary_intake_receipts WHERE operation_id = ?").get(operation)) return "ADMITTED";
  if (db.prepare("SELECT 1 FROM documentary_intake_holds WHERE operation_id = ?").get(operation)) return "HELD";
}

export function recordHold(db: DatabaseSync, operation: string, at: string, reason: string) {
  db.prepare("INSERT INTO documentary_intake_holds VALUES (?, ?, ?)").run(operation, at, reason);
}
