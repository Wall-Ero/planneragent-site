import {
  bindOperationalSignalsToScopeV1,
  createOperationalSignalEvaluationScopeV1,
} from "../../src/cockpit/operational.signal.evaluation.scope.v1";
import { CONVERSATIONAL_INTERPRETATION_INVARIANTS_V1 } from "../../src/conversation/cognition/conversational.cognition.contracts.v1";
import {
  EffectiveOperationalAuthorityProofRuntimeV1,
  scopeWithinV1,
  type EffectiveAuthorityProofStoreV1,
} from "../../src/governance/organizational-authority";
import type { CompanyId, CorrelationId, SessionId, TenantId } from "../../src/operational-identity/contracts/identifiers.v1";
import type { OrganizationalResponsibilityScopeV1 } from "../../src/operational-identity/contracts/track-b.v1";
import {
  OrganizationalParticipationRuntime,
  type ParticipationRuntimeDependencies,
} from "../../src/operational-identity/participation/participation.runtime.v1";
import {
  createCanonicalDocumentaryEvidenceRetentionV1,
  retrieveCanonicalDocumentaryEvidenceV1,
  type CanonicalDocumentaryEvidenceRetentionV1,
} from "../../src/reality/canonical.documentary.evidence.retention.v1";
import { classifyGovernedOperationalEvidenceV1 } from "../../src/reality/governed.operational.representation.v1";
import { canonicalInstant, isDigest, readSnapshotV1 } from "./snapshot.v1";

const STREAM = "DEV-02";
export const OFFLINE_READ_SCOPE_V1: OrganizationalResponsibilityScopeV1 = Object.freeze({
  domain: "pam.f1.offline",
  intents: Object.freeze(["INFORM"]),
  scopes: Object.freeze([STREAM]),
  limits: Object.freeze([]),
  team_or_subordinate_actor_ids: Object.freeze([]),
  operational_constraints: Object.freeze(["OFFLINE_HISTORICAL_READ_ONLY"]),
});

export type OfflineRequestV1 = Readonly<{
  request_id: CorrelationId;
  scope: string;
  tenant_id: TenantId;
  company_id: CompanyId;
  question: "HISTORICAL_STATUS" | "CURRENT_STATUS";
}>;

export type OfflineAdmissionV1 = Readonly<{
  mode: "SYNTHETIC_OFFLINE_ONLY";
  reference: string;
  tenant_id: TenantId;
  company_id: CompanyId;
  scope: typeof STREAM;
  zip_sha256: string;
  capture_sha256: string;
}>;

type Binding = Pick<OfflineAdmissionV1, "tenant_id" | "company_id" | "scope">;
type Dependencies = Readonly<{
  identity: ParticipationRuntimeDependencies;
  authority: EffectiveAuthorityProofStoreV1;
  actorForPrincipal: (principal: string) => string | undefined;
  findAdmission: (binding: Binding) => Promise<OfflineAdmissionV1 | null>;
  readSource: (admission: OfflineAdmissionV1) => Promise<Uint8Array | null>;
  retention: {
    save: (value: CanonicalDocumentaryEvidenceRetentionV1) => Promise<string>;
    find: (retentionId: string) => Promise<CanonicalDocumentaryEvidenceRetentionV1 | null>;
  };
}>;

function result<T extends object>(value: T) {
  return { ...value, ...CONVERSATIONAL_INTERPRETATION_INVARIANTS_V1, current_next_step_candidate_id: null } as const;
}

const denied = () => result({ outcome: "DENIED" } as const);
const unavailable = () => result({ outcome: "ABSTAINED", reason: "SOURCE_UNAVAILABLE" } as const);

/** Qualification entry point. The session reference and all repositories are supplied by the offline harness. */
export async function evaluateF1OfflineV1(
  dependencies: Dependencies,
  serverSessionId: SessionId,
  request: OfflineRequestV1,
) {
  if (!request) return denied();
  const { scope, company_id, tenant_id, request_id, question } = request;
  if (scope !== STREAM || !request_id || !company_id || !tenant_id || !serverSessionId ||
      (question !== "HISTORICAL_STATUS" && question !== "CURRENT_STATUS")) return denied();

  // One evaluation time for all authorization reads. Participation does not reject a malformed expiry on its own.
  const at = dependencies.identity.now();
  if (!canonicalInstant(at)) return denied();
  let authorityRef: string;
  let participationRef: string;
  try {
    const session = await dependencies.identity.sessions.find(serverSessionId);
    if (!session || session.version !== 1 || session.session_id !== serverSessionId ||
        session.lifecycle_state !== "ACTIVE" || !session.external_authentication_identity_id ||
        !canonicalInstant(session.issued_at) || !canonicalInstant(session.expires_at) ||
        session.issued_at > at || session.expires_at <= at) return denied();
    const participation = await new OrganizationalParticipationRuntime(
      { ...dependencies.identity, now: () => at }, { executing_component: "pam.f1.qualification.offline" },
    ).resolve({
      version: 1, session_id: serverSessionId, selected_company_id: company_id,
      claimed_tenant_id: tenant_id, claimed_principal_id: session.principal_id,
      correlation_id: request_id, causal_references: [],
    });
    if (participation.session_id !== session.session_id || participation.principal_id !== session.principal_id ||
        participation.owning_tenant_id !== tenant_id || participation.selected_company_id !== company_id) return denied();

    const actorId = dependencies.actorForPrincipal(participation.principal_id);
    if (!actorId) return denied();
    const proof = await new EffectiveOperationalAuthorityProofRuntimeV1(dependencies.authority)
      .resolveCurrentEffectiveOperationalAuthorityProofV1({
        version: 1, oag_actor_id: actorId, principal_id: participation.principal_id, tenant_id, company_id,
        requested_domain: OFFLINE_READ_SCOPE_V1.domain, requested_scope: OFFLINE_READ_SCOPE_V1,
        as_of: at, correlation_id: request_id, causal_references: [participation.participation_context_id],
      });
    if (proof.principal_id !== participation.principal_id || proof.membership_id !== participation.membership_id ||
        proof.oag_actor_id !== actorId || proof.company_id !== company_id || proof.tenant_id !== tenant_id ||
        !scopeWithinV1(proof.effective_scope, OFFLINE_READ_SCOPE_V1)) return denied();
    authorityRef = proof.authority_proof_id;
    participationRef = participation.participation_context_id;
  } catch {
    return denied();
  }

  if (question === "CURRENT_STATUS") {
    return result({ outcome: "ABSTAINED", reason: "HISTORICAL_ONLY" } as const);
  }

  let admission: OfflineAdmissionV1;
  let bytes: Uint8Array;
  try {
    const binding = { tenant_id, company_id, scope } as const;
    const stored = await dependencies.findAdmission(binding);
    if (!stored || stored.mode !== "SYNTHETIC_OFFLINE_ONLY" ||
        stored.tenant_id !== tenant_id || stored.company_id !== company_id || stored.scope !== scope ||
        !stored.reference || !isDigest(stored.zip_sha256) || !isDigest(stored.capture_sha256)) return unavailable();
    admission = Object.freeze({ ...stored });
    const loaded = await dependencies.readSource(admission);
    if (!loaded) return unavailable();
    bytes = loaded;
  } catch {
    return unavailable();
  }

  try {
    const snapshot = readSnapshotV1(bytes, admission, scope);
    const evaluationScope = await createOperationalSignalEvaluationScopeV1({
      version: 1, scope_type: "REQUEST_DATASET", request_id, company_id, domain: OFFLINE_READ_SCOPE_V1.domain,
      evidence_selection_ref: admission.reference, source_snapshot_ref: snapshot.snapshotRef,
    });
    const evaluation_scope = await bindOperationalSignalsToScopeV1({
      scope: evaluationScope, request_id, company_id, evidence_as_of: snapshot.packageAcquiredAt, evaluated_at: at,
    });
    const rows = [snapshot.stream, ...snapshot.tasks];
    const selected_entries = rows.map(({ reference }) => {
      const documentary_ref = `${snapshot.snapshotRef}/${reference}`;
      const introduction = classifyGovernedOperationalEvidenceV1({
        version: 1, evidence_ref: documentary_ref, evidence_kind: "CSV",
        provenance_refs: [snapshot.snapshotRef, admission.reference],
        causal_lineage_refs: [participationRef, authorityRef, evaluationScope.scope_id],
      });
      if (introduction.introduction_mode !== "REQUEST_BOUND_AD_HOC") throw new Error("DOCUMENTARY_INTRODUCTION_INVALID");
      return {
        documentary_ref, introduction, original_source_identity_ref: snapshot.sourceIdentity,
        source_document_digest: admission.capture_sha256, source_observation_time: { kind: "UNKNOWN" } as const,
        documentary_acquired_at: snapshot.registryReadCompletedAt,
      };
    });

    const context = { tenant_id, evaluation_scope, composition: null };
    const retention = await createCanonicalDocumentaryEvidenceRetentionV1({ ...context, selected_entries });
    const persistedId = await dependencies.retention.save(retention);
    if (persistedId !== retention.retention_id) throw new Error("DOCUMENTARY_RETENTION_ID_MISMATCH");
    const stored = await dependencies.retention.find(persistedId);
    if (!stored) throw new Error("DOCUMENTARY_RETENTION_UNAVAILABLE");
    const evidence = await Promise.all(selected_entries.map(entry =>
      retrieveCanonicalDocumentaryEvidenceV1(stored, entry.documentary_ref, { ...context, retention_id: persistedId })));
    return result({
      outcome: "HISTORICAL_OBSERVATION",
      stream: { ...snapshot.stream, documentary_ref: evidence[0]!.entry.documentary_ref },
      tasks: snapshot.tasks.map((task, index) => ({
        ...task, documentary_ref: evidence[index + 1]!.entry.documentary_ref,
      })),
      registry_acquired_at: snapshot.registryReadCompletedAt,
      package_acquired_at: snapshot.packageAcquiredAt,
      registry_modified_at: snapshot.registryModifiedAt,
      source_observation_time: "UNKNOWN",
      provider_atomic_revision: "UNKNOWN",
      cross_source_atomicity: "UNKNOWN",
      status_basis: "REGISTRY_REPORTED",
      retention_ref: persistedId,
    } as const);
  } catch (error) {
    return result({
      outcome: "ABSTAINED",
      reason: error instanceof Error && error.message === "SNAPSHOT_DIGEST_MISMATCH"
        ? "SNAPSHOT_DIGEST_MISMATCH" : "DOCUMENTARY_INTEGRITY_UNVERIFIED",
    } as const);
  }
}
