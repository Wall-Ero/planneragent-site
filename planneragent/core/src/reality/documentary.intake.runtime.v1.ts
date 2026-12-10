import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { DatabaseSync } from "node:sqlite";
import { createOperationalSignalEvaluationScopeV1 } from "../cockpit/operational.signal.evaluation.scope.v1";
import {
  createDocumentaryRequestBindingV1, verifyDocumentaryPayloadsV1,
  type DocumentaryRequestBindingV1, type DocumentarySourceV1,
} from "../operational-identity/authorization/documentary.authorization.contracts.v1";
import {
  DocumentaryAuthorizationRuntimeV1, revalidateConsumedDocumentaryAdmissionV1, sqliteOirDatabase,
} from "../operational-identity/authorization/documentary.authorization.runtime.v1";
import { identifier, type CompanyId, type SessionId } from "../operational-identity/contracts/identifiers.v1";
import { D1ParticipationRepository } from "../operational-identity/participation/participation.persistence.d1";
import { OrganizationalParticipationRuntime } from "../operational-identity/participation/participation.runtime.v1";
import { D1OperationalIdentityRepositories } from "../operational-identity/persistence/operational-identity.d1";
import { createCanonicalDocumentaryEvidenceRetentionV1 } from "./canonical.documentary.evidence.retention.v1";
import { classifyGovernedOperationalEvidenceV1 } from "./governed.operational.representation.v1";
import {
  openDocumentaryIntakeDatabaseV1, readIntakeStatus, readIssuedDecision, readRegisteredBinding,
  readReservation, readStage, readWinningDecision, recordHold, reserveStage, storeStage, withDocumentaryIntakeWriterV1,
  type StageScope, type StagedDocumentaryOperationV1,
} from "./documentary.intake.persistence.sqlite.v1";

type IntakePolicy = Readonly<{ resource: string; purpose: string; domain: string; now(): string }>;
type OperationResult = Readonly<{ operation: string; status: "STAGED" | "ADMITTED" | "HELD" }>;

const terminalFailures = new Set([
  "DOCUMENTARY_EXPIRED", "DOCUMENTARY_POLICY_DENIED", "DOCUMENTARY_POLICY_CHANGED",
  "DOCUMENTARY_SCOPE_INVALID", "DOCUMENTARY_PERMISSION_MISSING", "DOCUMENTARY_BINDING_MISMATCH",
  "DOCUMENTARY_PAYLOAD_INVALID",
]);

function sha(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function descriptors(id: string, workbook: Uint8Array, statement: Uint8Array): readonly DocumentarySourceV1[] {
  return [
    { source_id: `documentary-source:${id}:xlsx`, kind: "XLSX", provenance: "USER_SUPPLIED_DOCUMENT",
      byte_length: workbook.byteLength, sha256: sha(workbook) },
    { source_id: `documentary-source:${id}:statement`, kind: "USER_STATEMENT", provenance: "USER_REPORTED_UNVERIFIED",
      byte_length: statement.byteLength, sha256: sha(statement) },
  ];
}

function verifyStage(stage: StagedDocumentaryOperationV1, binding?: DocumentaryRequestBindingV1) {
  const expected = descriptors(stage.id, stage.workbook, stage.statement);
  if (JSON.stringify(stage.manifest) !== JSON.stringify(expected)) throw new Error("DOCUMENTARY_PAYLOAD_INVALID");
  const payloads = [{ source_id: expected[0]!.source_id, bytes: stage.workbook },
    { source_id: expected[1]!.source_id, bytes: stage.statement }];
  if (binding) {
    const { request_id, policy_version, valid_from, expires_at } = binding.context;
    const canonical = createDocumentaryRequestBindingV1(
      { ...stage.scope, request_id, policy_version, valid_from, expires_at }, expected);
    if (canonical.binding_digest !== binding.binding_digest || !verifyDocumentaryPayloadsV1(binding, payloads)) {
      throw new Error("DOCUMENTARY_PAYLOAD_INVALID");
    }
  }
  return payloads;
}

/** Entry points for the trusted synthetic harness. No artifact or source disclosure. */
export class DocumentaryIntakeRuntimeV1 {
  readonly #authority: DocumentaryAuthorizationRuntimeV1;

  readonly #filename: string;
  readonly #policy: IntakePolicy;

  constructor(filename: string, policy: IntakePolicy) {
    this.#filename = filename;
    this.#policy = Object.freeze({ ...policy });
    this.#authority = new DocumentaryAuthorizationRuntimeV1(filename, () => this.#instant());
  }

  async reserve(session: SessionId, company: CompanyId): Promise<string> {
    const operation = randomUUID();
    await this.#retry(() => withDocumentaryIntakeWriterV1(this.#filename, async db => {
      const scope = await this.#resolveScope(db, session, company, operation);
      reserveStage(db, operation, scope, this.#policy.domain);
    }));
    return operation;
  }

  async stage(session: SessionId, company: CompanyId, workbook: Uint8Array, statement: Uint8Array, operation: string): Promise<OperationResult> {
    if (!company || !(workbook instanceof Uint8Array) || !(statement instanceof Uint8Array) ||
      !workbook.byteLength || !statement.byteLength) throw new Error("DOCUMENTARY_INTAKE_INVALID");
    const originalWorkbook = Uint8Array.from(workbook);
    const originalStatement = Uint8Array.from(statement);
    const manifest = descriptors(operation, originalWorkbook, originalStatement);

    await this.#retry(() => withDocumentaryIntakeWriterV1(this.#filename, async db => {
      const reservation = readReservation(db, operation);
      if (!reservation || reservation.scope.session_id !== session || reservation.scope.company_id !== company) {
        throw new Error("DOCUMENTARY_INTAKE_SCOPE_INVALID");
      }
      const current = await this.#resolveScope(db, session, company, operation);
      // A fresh participation resolution has its own ID. Keep the reservation's original binding.
      const currentBinding = { ...current, participation_context_id: reservation.scope.participation_context_id };
      if (JSON.stringify(currentBinding) !== JSON.stringify(reservation.scope) || reservation.domain !== this.#policy.domain) {
        throw new Error("DOCUMENTARY_INTAKE_SCOPE_INVALID");
      }
      const prior = readStage(db, operation);
      if (prior) {
        if (JSON.stringify(prior.scope) !== JSON.stringify(reservation.scope) || prior.domain !== reservation.domain ||
          JSON.stringify(prior.manifest) !== JSON.stringify(manifest) ||
          !Buffer.from(prior.workbook).equals(originalWorkbook) || !Buffer.from(prior.statement).equals(originalStatement)) {
          throw new Error("DOCUMENTARY_INTAKE_STAGE_MISMATCH");
        }
        return;
      }
      storeStage(db, { id: operation, scope: reservation.scope, domain: reservation.domain, acquiredAt: this.#instant(),
        workbook: originalWorkbook, statement: originalStatement, manifest });
    }));
    return { operation, status: "STAGED" };
  }

  async #resolveScope(
    db: DatabaseSync, session: SessionId, selectedCompany: CompanyId, operation: string,
  ): Promise<StageScope> {
    const oir = sqliteOirDatabase(db);
    const repositories = new D1OperationalIdentityRepositories(oir);
    const participation = new D1ParticipationRepository(oir);
    const authenticated = await repositories.sessions.find(session);
    if (!authenticated || authenticated.lifecycle_state !== "ACTIVE") throw new Error("SESSION_INVALID");
    const selection = await participation.latestSelection(session);
    if (selection?.company_id !== selectedCompany) throw new Error("DOCUMENTARY_INTAKE_SCOPE_INVALID");
    const runtime = new OrganizationalParticipationRuntime({
      sessions: repositories.sessions, principals: repositories.principals, participation,
      now: () => this.#instant(), ids: {
        participationContextId: () => identifier("ParticipationContextId", randomUUID()),
        companySelectionId: randomUUID, participationAuditEventId: randomUUID,
      },
    }, { executing_component: "documentary.intake.stage.v1" });
    // Validate the existing server-side selection without rewriting it on retries.
    const current = await runtime.resolve({ version: 1, session_id: session,
      correlation_id: identifier("CorrelationId", operation), causal_references: [] });
    if (current.selected_company_id !== selectedCompany) throw new Error("DOCUMENTARY_INTAKE_SCOPE_INVALID");
    return {
      session_id: current.session_id, principal_id: current.principal_id, membership_id: current.membership_id,
      tenant_id: current.owning_tenant_id, company_id: current.selected_company_id,
      correlation_id: current.correlation_id, participation_context_id: current.participation_context_id,
      membership_state_version: current.membership_state_version, ownership_reference: current.ownership_reference,
      company_selection_reference: current.company_selection_reference,
      resource: this.#policy.resource, purpose: this.#policy.purpose,
    };
  }

  resume(session: SessionId, operation: string): Promise<OperationResult> {
    return this.#retry(() => this.#resumeOnce(session, operation));
  }

  async #retry<T>(action: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await action();
      } catch (error) {
        if (attempt === 8 || !(error instanceof Error) ||
          (!("errcode" in error && error.errcode === 5) && error.message !== "DOCUMENTARY_REPLAY")) throw error;
        await delay(5 * (attempt + 1));
      }
    }
  }

  async #resumeOnce(session: SessionId, operation: string): Promise<OperationResult> {
    const state = this.#read(db => {
      const stage = this.#requireStage(db, session, operation);
      return { stage, status: readIntakeStatus(db, operation), binding: readRegisteredBinding(db, stage) };
    });
    if (state.status) return { operation, status: state.status };

    let binding = state.binding;
    try {
      verifyStage(state.stage, binding);
      binding ??= await this.#authority.register(state.stage.scope, operation, state.stage.manifest);
      const request = binding.context.request_id;
      const decision = this.#read(db => readWinningDecision(db, request) ?? readIssuedDecision(db, request));
      if (!this.#read(db => readWinningDecision(db, request))) {
        const issued = decision ? identifier("AuthorizationDecisionId", decision) : await this.#authority.issue(state.stage.scope, binding);
        // Canonical consumption checks the winning claim again under its writer lock.
        if (!this.#read(db => readWinningDecision(db, request))) {
          await this.#authority.consume(state.stage.scope, issued, binding, verifyStage(state.stage, binding));
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      if (binding && this.#read(db => readWinningDecision(db, binding!.context.request_id))) {
        return this.#finalize(session, operation);
      }
      if (!terminalFailures.has(reason)) throw error;
      return withDocumentaryIntakeWriterV1(this.#filename, db => {
        this.#requireStage(db, session, operation);
        const status = readIntakeStatus(db, operation);
        if (status) return { operation, status };
        recordHold(db, operation, this.#instant(), reason);
        return { operation, status: "HELD" };
      });
    }
    return this.#finalize(session, operation);
  }

  #finalize(session: SessionId, operation: string): Promise<OperationResult> {
    return withDocumentaryIntakeWriterV1(this.#filename, async db => {
      const stage = this.#requireStage(db, session, operation);
      const status = readIntakeStatus(db, operation);
      if (status) return { operation, status };
      const binding = readRegisteredBinding(db, stage);
      const request = binding?.context.request_id;
      const decision = request && readWinningDecision(db, request);
      if (!binding || !request || !decision) throw new Error("DOCUMENTARY_INTAKE_CLAIM_REQUIRED");
      try {
        verifyStage(stage, binding);
        const admission = `documentary-admission:${request}`;
        const scope = await createOperationalSignalEvaluationScopeV1({
          version: 1, scope_type: "REQUEST_DATASET", request_id: request, company_id: stage.scope.company_id,
          domain: stage.domain, evidence_selection_ref: admission,
          source_snapshot_ref: `documentary-source-snapshot:sha256:${binding.manifest_digest}`,
        });
        const retention = await createCanonicalDocumentaryEvidenceRetentionV1({
          tenant_id: stage.scope.tenant_id, composition: null,
          evaluation_scope: { version: 1, scope, evidence_as_of: stage.acquiredAt, evaluated_at: this.#instant() },
          selected_entries: stage.manifest.map(source => {
            const documentary_ref = `documentary-entry:${source.source_id}`;
            const introduction = classifyGovernedOperationalEvidenceV1({
              version: 1, evidence_ref: documentary_ref, evidence_kind: source.kind,
              provenance_refs: [source.provenance, source.source_id], causal_lineage_refs: [admission, request, decision],
            });
            if (introduction.introduction_mode !== "REQUEST_BOUND_AD_HOC") throw new Error("DOCUMENTARY_BINDING_MISMATCH");
            return { documentary_ref, introduction, original_source_identity_ref: source.source_id,
              source_document_digest: source.sha256, documentary_acquired_at: stage.acquiredAt,
              source_observation_time: { kind: "UNKNOWN" } };
          }),
        });
        const retentionJson = JSON.stringify(retention);
        const at = this.#instant();
        const validity = await revalidateConsumedDocumentaryAdmissionV1(
          db, stage.scope, binding, identifier("AuthorizationDecisionId", decision), at);
        const insert = db.prepare("INSERT INTO documentary_intake_receipts VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        const admittedAt = this.#instant();
        if (admittedAt < at || Date.parse(admittedAt) >= validity.expiresAt) throw new Error("DOCUMENTARY_EXPIRED");
        if (validity.ownershipInvalidAt !== undefined && admittedAt >= validity.ownershipInvalidAt) {
          throw new Error("DOCUMENTARY_SCOPE_INVALID");
        }
        insert.run(operation, request, decision, binding.binding_digest, admission, admittedAt, retention.retention_id, retentionJson);
        return { operation, status: "ADMITTED" };
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        if (!terminalFailures.has(reason)) throw error;
        recordHold(db, operation, this.#instant(), reason);
        return { operation, status: "HELD" };
      }
    });
  }

  #requireStage(db: DatabaseSync, session: SessionId, operation: string) {
    const stage = readStage(db, operation);
    if (!stage || stage.scope.session_id !== session) throw new Error("DOCUMENTARY_INTAKE_UNAVAILABLE");
    return stage;
  }

  #read<T>(read: (db: DatabaseSync) => T): T {
    const db = openDocumentaryIntakeDatabaseV1(this.#filename);
    try { return read(db); } finally { db.close(); }
  }

  #instant(): string {
    const at = this.#policy.now();
    const ms = Date.parse(at);
    if (!Number.isFinite(ms) || at !== new Date(ms).toISOString()) throw new Error("DOCUMENTARY_TIME_INVALID");
    return at;
  }
}
