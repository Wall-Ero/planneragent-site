import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { identifier, type AuthorizationDecisionId } from "../contracts/identifiers.v1";
import type { AuthorizationDecisionV1 } from "../contracts/track-a.v1";
import { D1ParticipationRepository } from "../participation/participation.persistence.d1";
import { D1OperationalIdentityRepositories } from "../persistence/operational-identity.d1";
import {
  createDocumentaryRequestBindingV1,
  DOCUMENTARY_CAPABILITY_V1,
  evaluateDocumentaryContractV1,
  verifyDocumentaryPayloadsV1,
  type DocumentaryRequestBindingV1,
  type DocumentaryRequestContextV1,
  type DocumentarySourceV1,
} from "./documentary.authorization.contracts.v1";

type DocumentaryScope = Omit<DocumentaryRequestContextV1, "request_id" | "policy_version" | "valid_from" | "expires_at">;
type DocumentaryPayload = Parameters<typeof verifyDocumentaryPayloadsV1>[1][number];
type RequestRow = {
  request_id: DocumentaryRequestContextV1["request_id"];
  binding_digest: string;
  binding_json: string;
  policy_fingerprint: string;
};

const decisionScopeKeys = [
  "principal_id", "session_id", "membership_id", "company_id", "tenant_id", "resource", "purpose", "policy_version",
] as const;

function fail(code: string): never {
  throw new Error(code);
}

/** Translate the prepared-statement methods used by the canonical OIR repositories onto one SQLite connection. */
export function sqliteOirDatabase(db: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      return {
        bind(...values: SQLInputValue[]) {
          return {
            async first<T>() {
              return (statement.get(...values) as T | undefined) ?? null;
            },
            async all<T>() {
              return { results: statement.all(...values) as T[] };
            },
            async run() {
              const result = statement.run(...values);
              return { meta: { changes: Number(result.changes) } };
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

function readBinding(scope: DocumentaryScope, submitted: DocumentaryRequestBindingV1) {
  try {
    const { request_id, policy_version, valid_from, expires_at } = submitted.context;
    const binding = createDocumentaryRequestBindingV1(
      { ...scope, request_id, policy_version, valid_from, expires_at }, submitted.sources,
    );
    const declared = createDocumentaryRequestBindingV1(submitted.context, submitted.sources);
    if (submitted.version === binding.version && submitted.capability === binding.capability &&
      submitted.binding_digest === binding.binding_digest && declared.binding_digest === binding.binding_digest &&
      submitted.manifest_digest === binding.manifest_digest) return binding;
  } catch {
    // All malformed and mismatched caller bindings have the same failure.
  }
  return fail("DOCUMENTARY_BINDING_MISMATCH");
}

function readRequest(db: DatabaseSync, binding: DocumentaryRequestBindingV1) {
  const request = db.prepare("SELECT * FROM oir_documentary_requests WHERE request_id = ? AND tenant_id = ?")
    .get(binding.context.request_id, binding.context.tenant_id) as RequestRow | undefined;
  if (!request || request.binding_digest !== binding.binding_digest) fail("DOCUMENTARY_BINDING_MISMATCH");
  return request;
}

function readPolicy(db: DatabaseSync, scope: DocumentaryScope, sources: readonly DocumentarySourceV1[]) {
  const row = db.prepare(`SELECT policy_version, validity_ms, allow_xlsx, allow_user_statement
    FROM oir_documentary_policies WHERE tenant_id = ? AND company_id = ? AND resource = ? AND purpose = ?`)
    .get(scope.tenant_id, scope.company_id, scope.resource, scope.purpose);
  if (!row || typeof row.policy_version !== "string" ||
    typeof row.validity_ms !== "number" || !Number.isSafeInteger(row.validity_ms) || row.validity_ms <= 0 ||
    !sources.every(source => source.kind === "XLSX" ? row.allow_xlsx === 1 : row.allow_user_statement === 1)) {
    fail("DOCUMENTARY_POLICY_DENIED");
  }
  return {
    version: identifier("PolicyVersionId", row.policy_version),
    validity_ms: row.validity_ms,
    fingerprint: JSON.stringify([row.policy_version, row.validity_ms, row.allow_xlsx, row.allow_user_statement]),
  };
}

async function currentScope(
  db: DatabaseSync, repositories: D1OperationalIdentityRepositories, scope: DocumentaryScope, at: string,
) {
  const participation = new D1ParticipationRepository(sqliteOirDatabase(db));
  const [principal, session, membership, selection, ownerships, permissions] = await Promise.all([
    repositories.principals.find(scope.principal_id),
    repositories.sessions.find(scope.session_id),
    participation.membershipById(scope.membership_id),
    participation.latestSelection(scope.session_id),
    participation.currentOwnerships(scope.company_id, at),
    participation.rolePermissions(scope.membership_id),
  ]);
  const time = Date.parse(at);
  if (principal?.lifecycle_state !== "ACTIVE" || session?.lifecycle_state !== "ACTIVE" ||
    session.principal_id !== scope.principal_id || !(Date.parse(session.issued_at) <= time) ||
    !(time < Date.parse(session.expires_at)) ||
    membership?.lifecycle_state !== "ACTIVE" || membership.principal_id !== scope.principal_id ||
    membership.company_id !== scope.company_id || membership.state_version !== scope.membership_state_version ||
    !selection || selection.invalidated_at !== null || selection.principal_id !== scope.principal_id ||
    selection.membership_id !== scope.membership_id || selection.company_id !== scope.company_id ||
    selection.selection_reference !== scope.company_selection_reference || !(Date.parse(selection.selected_at) <= time) ||
    ownerships.length !== 1 || ownerships[0]?.tenant_id !== scope.tenant_id ||
    ownerships[0].ownership_reference !== scope.ownership_reference) {
    fail("DOCUMENTARY_SCOPE_INVALID");
  }
  if (!permissions.some(permission => permission.permission_code === DOCUMENTARY_CAPABILITY_V1)) {
    fail("DOCUMENTARY_PERMISSION_MISSING");
  }
  return {
    session_expiry: Date.parse(session.expires_at),
    authenticated_actor: {
      actor_kind: principal.actor_kind,
      external_authentication_identity_id: session.external_authentication_identity_id,
    },
  };
}

function requireWindow(binding: DocumentaryRequestBindingV1, at: string) {
  if (at < binding.context.valid_from || at >= binding.context.expires_at) {
    fail("DOCUMENTARY_EXPIRED");
  }
}

function assertPolicy(
  db: DatabaseSync, binding: DocumentaryRequestBindingV1, fingerprint: string,
) {
  const policy = readPolicy(db, binding.context, binding.sources);
  if (policy.version !== binding.context.policy_version || policy.fingerprint !== fingerprint) {
    fail("DOCUMENTARY_POLICY_CHANGED");
  }
}

/** Revalidate an already consumed claim on the admission writer's connection. */
export async function revalidateConsumedDocumentaryAdmissionV1(
  db: DatabaseSync, scope: DocumentaryScope, submitted: DocumentaryRequestBindingV1,
  decisionId: AuthorizationDecisionId, at: string,
): Promise<{ expiresAt: number; ownershipInvalidAt?: string }> {
  if (!db.isTransaction) fail("DOCUMENTARY_ADMISSION_TRANSACTION_REQUIRED");
  const binding = readBinding(scope, submitted);
  const request = readRequest(db, binding);
  const context = binding.context;
  const repositories = new D1OperationalIdentityRepositories(sqliteOirDatabase(db));
  const decision = await repositories.authorizations.find(decisionId);
  const link = db.prepare(`SELECT b.binding_digest, c.claimed_at, s.issued_at, s.consumed_at
    FROM oir_documentary_decision_bindings b
    JOIN oir_documentary_claims c USING (request_id, decision_id)
    JOIN oir_authorization_consumptions s ON s.authorization_decision_id = b.decision_id
    WHERE b.request_id = ? AND b.decision_id = ? AND s.lifecycle_state = 'CONSUMED'
      AND s.consumption_reference = ?`)
    .get(context.request_id, decisionId, `documentary:${context.request_id}`);
  if (!decision || !link || decision.permission !== DOCUMENTARY_CAPABILITY_V1 || decision.decision !== "ADMITTED" ||
    link.binding_digest !== binding.binding_digest || decisionScopeKeys.some(key => decision[key] !== context[key]) ||
    link.issued_at !== decision.issued_at || typeof link.claimed_at !== "string" ||
    link.claimed_at !== link.consumed_at || link.claimed_at < decision.issued_at ||
    link.claimed_at >= decision.expires_at || link.claimed_at > at ||
    decision.issued_at < context.valid_from || decision.expires_at > context.expires_at) {
    fail("DOCUMENTARY_BINDING_MISMATCH");
  }
  requireWindow(binding, at);
  if (at >= decision.expires_at) fail("DOCUMENTARY_EXPIRED");
  const current = await currentScope(db, repositories, scope, at);
  assertPolicy(db, binding, request.policy_fingerprint);
  const expiresAt = Math.min(current.session_expiry, Date.parse(decision.expires_at), Date.parse(context.expires_at));
  // The writer lock freezes rows, but effective-time boundaries can still elapse.
  // Enumerate boundary timestamps only. The canonical resolver decides validity at each instant.
  const boundaries = db.prepare(`SELECT effective_from AS boundary FROM oir_tenant_company_ownership WHERE company_id = ?
    UNION SELECT effective_until FROM oir_tenant_company_ownership WHERE company_id = ?
    ORDER BY boundary`).all(scope.company_id, scope.company_id);
  for (const { boundary } of boundaries) {
    if (typeof boundary !== "string" || boundary <= at || boundary >= new Date(expiresAt).toISOString()) continue;
    try {
      await currentScope(db, repositories, scope, boundary);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "DOCUMENTARY_SCOPE_INVALID") throw error;
      return { expiresAt, ownershipInvalidAt: boundary };
    }
  }
  return { expiresAt };
}

/**
 * The caller supplies resolved server scope and a stable server operation key.
 * Each operation uses an owned SQLite connection and reserves the writer before revalidation.
 */
export class DocumentaryAuthorizationRuntimeV1 {
  constructor(
    private readonly filename: string,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async register(
    scope: DocumentaryScope, logicalKey: string, sources: readonly DocumentarySourceV1[],
  ): Promise<DocumentaryRequestBindingV1> {
    if (typeof logicalKey !== "string" || !logicalKey || logicalKey !== logicalKey.trim()) {
      fail("DOCUMENTARY_REQUEST_KEY_INVALID");
    }
    const trustedScope = { ...scope };
    const manifest = sources.map(source => ({ ...source }));
    return this.transaction(async (db, repositories, at) => {
      const current = await currentScope(db, repositories, trustedScope, at);
      const old = db.prepare("SELECT * FROM oir_documentary_requests WHERE tenant_id = ? AND logical_key = ?")
        .get(trustedScope.tenant_id, logicalKey) as RequestRow | undefined;
      if (old) {
        const binding = readBinding(trustedScope, { ...JSON.parse(old.binding_json), sources: manifest });
        if (binding.binding_digest !== old.binding_digest) fail("DOCUMENTARY_BINDING_MISMATCH");
        assertPolicy(db, binding, old.policy_fingerprint);
        requireWindow(binding, at);
        return binding;
      }

      const policy = readPolicy(db, trustedScope, manifest);
      const binding = createDocumentaryRequestBindingV1({
        ...trustedScope,
        request_id: identifier("DocumentaryRequestId", randomUUID()),
        policy_version: policy.version,
        valid_from: at,
        expires_at: new Date(Math.min(Date.parse(at) + policy.validity_ms, current.session_expiry)).toISOString(),
      }, manifest);
      db.prepare(`INSERT INTO oir_documentary_requests (
        request_id, tenant_id, logical_key, binding_digest, binding_json, policy_fingerprint
      ) VALUES (?, ?, ?, ?, ?, ?)`).run(
        binding.context.request_id, binding.context.tenant_id, logicalKey, binding.binding_digest,
        JSON.stringify(binding), policy.fingerprint,
      );
      return binding;
    });
  }

  async issue(scope: DocumentaryScope, submitted: DocumentaryRequestBindingV1): Promise<AuthorizationDecisionId> {
    const binding = readBinding(scope, submitted);
    const context = binding.context;
    return this.transaction(async (db, repositories, at) => {
      const request = readRequest(db, binding);
      requireWindow(binding, at);
      const current = await currentScope(db, repositories, context, at);
      assertPolicy(db, binding, request.policy_fingerprint);
      if (db.prepare("SELECT 1 FROM oir_documentary_claims WHERE request_id = ?").get(context.request_id)) {
        fail("DOCUMENTARY_REPLAY");
      }

      const decisionId = identifier("AuthorizationDecisionId", randomUUID());
      const decision: AuthorizationDecisionV1 = {
        version: 1,
        authorization_decision_id: decisionId,
        permission: DOCUMENTARY_CAPABILITY_V1,
        decision: "ADMITTED",
        principal_id: context.principal_id,
        session_id: context.session_id,
        membership_id: context.membership_id,
        company_id: context.company_id,
        tenant_id: context.tenant_id,
        resource: context.resource,
        purpose: context.purpose,
        policy_version: context.policy_version,
        issued_at: at,
        expires_at: new Date(Math.min(Date.parse(context.expires_at), current.session_expiry)).toISOString(),
        reason_codes: [],
      };
      await repositories.authorizations.create(decision);
      await repositories.authorizations.issueConsumption(decisionId, at);
      db.prepare("INSERT INTO oir_documentary_decision_bindings VALUES (?, ?, ?)")
        .run(decisionId, context.request_id, binding.binding_digest);
      await this.audit(repositories, binding, decisionId, current.authenticated_actor, "issue", at);
      return decisionId;
    });
  }

  /** Consume the authorization for the verified bytes. Admission and delivery have separate boundaries. */
  async consume(
    scope: DocumentaryScope, decisionId: AuthorizationDecisionId, submitted: DocumentaryRequestBindingV1,
    payloads: readonly DocumentaryPayload[],
  ): Promise<void> {
    const binding = readBinding(scope, submitted);
    if (!verifyDocumentaryPayloadsV1(binding, payloads)) fail("DOCUMENTARY_PAYLOAD_INVALID");
    const context = binding.context;
    return this.transaction(async (db, repositories, at) => {
      const request = readRequest(db, binding);
      const decision = await repositories.authorizations.find(decisionId);
      const link = db.prepare("SELECT request_id, binding_digest FROM oir_documentary_decision_bindings WHERE decision_id = ?")
        .get(decisionId);
      if (!decision || link?.request_id !== context.request_id || link.binding_digest !== binding.binding_digest ||
        decisionScopeKeys.some(key => decision[key] !== context[key])) {
        fail("DOCUMENTARY_BINDING_MISMATCH");
      }

      requireWindow(binding, at);
      if (at >= decision.expires_at) fail("DOCUMENTARY_EXPIRED");
      const current = await currentScope(db, repositories, context, at);
      assertPolicy(db, binding, request.policy_fingerprint);
      const state = db.prepare("SELECT lifecycle_state, issued_at FROM oir_authorization_consumptions WHERE authorization_decision_id = ?")
        .get(decisionId);
      if (state?.lifecycle_state === "CONSUMED" ||
        db.prepare("SELECT 1 FROM oir_documentary_claims WHERE request_id = ?").get(context.request_id)) {
        fail("DOCUMENTARY_REPLAY");
      }
      const evaluation = evaluateDocumentaryContractV1({
        binding,
        decision: {
          version: decision.version, decision_id: decisionId, capability: decision.permission,
          outcome: decision.decision, binding_digest: binding.binding_digest, coverage: binding.sources,
          issued_at: decision.issued_at, expires_at: decision.expires_at,
          consumption_state: state?.lifecycle_state === "ISSUED" && state.issued_at === decision.issued_at
            ? "ISSUED" : "NOT_ISSUED",
        },
        current: { context, participation_status: "ACTIVE", request_usage: "UNUSED" },
        evaluated_at: at,
      });
      if (!evaluation.eligible) fail("DOCUMENTARY_CONTRACT_DENIED");

      db.prepare("INSERT INTO oir_documentary_claims VALUES (?, ?, ?)").run(context.request_id, decisionId, at);
      const consumed = await repositories.authorizations.consume(decisionId, at, `documentary:${context.request_id}`);
      if (!consumed) fail("DOCUMENTARY_REPLAY");
      await this.audit(repositories, binding, decisionId, current.authenticated_actor, "consume", at);
    });
  }

  private async audit(
    repositories: D1OperationalIdentityRepositories, binding: DocumentaryRequestBindingV1,
    decisionId: AuthorizationDecisionId, actor: Awaited<ReturnType<typeof currentScope>>["authenticated_actor"],
    operation: "issue" | "consume", at: string,
  ) {
    const context = binding.context;
    await repositories.audit.append({
      version: 1,
      audit_event_id: identifier("AuditEventId", randomUUID()),
      authenticated_actor: actor,
      executing_component: `oir.documentary.authorization.${operation}.v1`,
      principal_id: context.principal_id,
      session_id: context.session_id,
      participation_context_id: context.participation_context_id,
      correlation_id: context.correlation_id,
      authorization_decision_id: decisionId,
      caused_by: [
        identifier("AuditLineageReference", context.request_id),
        identifier("AuditLineageReference", binding.binding_digest),
      ],
      recorded_at: at,
    });
  }

  private async transaction<T>(
    action: (db: DatabaseSync, repositories: D1OperationalIdentityRepositories, at: string) => Promise<T>,
  ): Promise<T> {
    const db = new DatabaseSync(this.filename, { enableForeignKeyConstraints: true });
    try {
      db.exec("PRAGMA recursive_triggers = ON; BEGIN IMMEDIATE;");
      const at = this.now();
      const timestamp = Date.parse(at);
      if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== at) fail("DOCUMENTARY_TIME_INVALID");
      const result = await action(db, new D1OperationalIdentityRepositories(sqliteOirDatabase(db)), at);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    } finally {
      db.close();
    }
  }
}
