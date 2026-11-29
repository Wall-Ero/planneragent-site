import { createHash } from "node:crypto";
import { verifyOperationalSignalEvaluationScopeV1, type OperationalSignalScopeBindingV1 } from "../cockpit/operational.signal.evaluation.scope.v1";
import { createOperationalSubjectRefV1 } from "../cognition/canonical.operational.roles.v1";
import { resolveDocumentaryAuthorityBindingV1, type SyntheticDocumentaryAdmissionV1 } from "../governance/organizational-authority/documentary.authority.binding.v1";
import { deepFreeze } from "../governance/organizational-representation/organizational.representation.policy.v1";
import { READ_EDGE_OBSERVATIONS } from "../industrial/capabilities";
import { isConnectorIdentityCoherent, type ConnectorAccessServices, type ConnectorIdentity, type WorkloadIdentityEvidence } from "../industrial/connector.access";
import type { OrganizationalResponsibilityScopeV1 } from "../operational-identity/contracts/track-b.v1";
import type { ParticipationResolutionRequestV1 } from "../operational-identity/participation/participation.contracts.v1";
import type { OrganizationalParticipationRuntime } from "../operational-identity/participation/participation.runtime.v1";
import {
  createGovernedOperationalRepresentationV2, resolvePersistentRepresentationScopeV2,
  type PersistentRepresentationGrantV2,
} from "./governed.operational.representation.v1";

const stream = "DEV-02";
const perimeter = "project:DEV-02";
const subjectKind = "PROJECT_ACTIVITY";

type SnapshotReferenceV1 = Readonly<{
  source_identity_ref: string;
  revision_ref: string;
  source_snapshot_ref: string;
}>;

type AdmissionV1 = SnapshotReferenceV1 &
  Pick<SyntheticDocumentaryAdmissionV1, "admission_ref" | "documentary_ref" | "expected_sha256" | "retention_id" | "retention"> &
  Readonly<{
    tenant_id: string;
    company_id: string;
    governed_scope_ref: string;
    representation_id: string;
    profile_digest: string;
    lifecycle: string;
    valid_from: string;
    valid_until: string;
    historical_only: boolean;
    task_sheet_id: number;
  }>;

type ConfigurationV1 = Pick<PersistentRepresentationGrantV2,
  "representation" | "profile" | "evidence_kind" | "dimension_ref" | "operational_state_ref" | "allowed_state_refs"> &
  Readonly<{
    connector: ConnectorIdentity;
    workload_id: string;
    requested_scope: OrganizationalResponsibilityScopeV1;
  }>;

type DependenciesV1 = Readonly<{
  db: D1Database;
  participation: Pick<OrganizationalParticipationRuntime, "resolve">;
  now(): string;
  access: ConnectorAccessServices;
  sources: Readonly<{
    mode: "SYNTHETIC_OFFLINE_ONLY";
    find(query: Readonly<{
      tenant_id: string;
      company_id: string;
      governed_scope_ref: string;
      source_identity_ref: string;
      source_snapshot_ref: string;
      request_id: string;
    }>): Promise<readonly AdmissionV1[]>;
    read(reference: SnapshotReferenceV1): Promise<Uint8Array | null>;
  }>;
}>;

type RequestV1 = Readonly<{
  participation: ParticipationResolutionRequestV1;
  evaluation: OperationalSignalScopeBindingV1;
  workload: WorkloadIdentityEvidence;
  acquisition_context_ref: string;
}>;

const isRef = (value: unknown): value is string =>
  typeof value === "string" && /^[^\s\u0000-\u001f\u007f]+$/u.test(value);
const isInstant = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const isPositiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("WORK_REGISTRY_INVALID_RECORD");
  return value as Record<string, unknown>;
}

function parseTask(value: unknown, allowedStates: readonly string[], acquiredAt: string) {
  const { task_id, stream_id, state_ref, sheet_id, row_number, observed_at, effective_from, effective_until } = record(value);
  if (typeof task_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(task_id) ||
      task_id === stream || stream_id !== stream || typeof state_ref !== "string" ||
      !allowedStates.includes(state_ref) || !isPositiveInteger(sheet_id) ||
      !isPositiveInteger(row_number) || row_number < 2) {
    throw new Error("WORK_REGISTRY_INVALID_TASK");
  }
  if ((observed_at !== undefined && (!isInstant(observed_at) || observed_at > acquiredAt)) ||
      (effective_from !== undefined && (!isInstant(effective_from) || effective_from !== observed_at)) ||
      (effective_until !== undefined && (!isInstant(effective_until) || !effective_from || effective_until <= effective_from))) {
    throw new Error("WORK_REGISTRY_INVALID_TASK_TIME");
  }
  return {
    task_id, stream_id, state_ref, sheet_id, row_number,
    observed_at: observed_at as string | undefined,
    effective_from: effective_from as string | undefined,
    effective_until: effective_until as string | undefined,
  };
}

/** The retained digest attests the immutable offline export before this resolver reads its bytes. */
async function verifySnapshot(
  bytes: Uint8Array, admission: AdmissionV1, config: ConfigurationV1, acquiredAt: string,
) {
  if (createHash("sha256").update(bytes).digest("hex") !== admission.expected_sha256) {
    throw new Error("WORK_REGISTRY_DIGEST_MISMATCH");
  }
  const snapshot = record(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)));
  if (snapshot.version !== 1 || snapshot.source_identity_ref !== admission.source_identity_ref ||
      snapshot.revision_ref !== admission.revision_ref || snapshot.source_snapshot_ref !== admission.source_snapshot_ref ||
      snapshot.tenant_id !== admission.tenant_id || snapshot.company_id !== admission.company_id ||
      snapshot.governed_scope_ref !== perimeter || snapshot.profile_digest !== config.profile.profile_digest ||
      snapshot.stream_id !== stream || snapshot.acquired_at !== acquiredAt ||
      !Array.isArray(snapshot.rows) || snapshot.rows.length === 0) {
    throw new Error("WORK_REGISTRY_SNAPSHOT_MISMATCH");
  }

  const tasks = new Set<string>();
  const sourceRows = new Set<string>();
  const rows = [];
  for (const row of snapshot.rows) {
    const task = parseTask(row, config.allowed_state_refs, acquiredAt);
    if (task.sheet_id !== admission.task_sheet_id) throw new Error("WORK_REGISTRY_TASK_SHEET_MISMATCH");
    const source_row_ref = `${admission.documentary_ref}/sha256:${admission.expected_sha256}/${task.sheet_id}/${task.row_number}`;
    if (tasks.has(task.task_id) || sourceRows.has(source_row_ref)) throw new Error("WORK_REGISTRY_DUPLICATE_TASK_OR_ROW");
    tasks.add(task.task_id);
    sourceRows.add(source_row_ref);
    const subject = await createOperationalSubjectRefV1({
      version: 1, tenant_id: admission.tenant_id, company_id: admission.company_id, profile: config.profile,
      subject_kind: subjectKind, subject_ref: `${perimeter}/${task.task_id}`,
    });
    rows.push({ ...task, subject_id: subject.subject_id, source_row_ref });
  }
  return rows;
}

export function createWorkRegistrySourceAdmissionResolverV1(configuration: ConfigurationV1, dependencies: DependenciesV1) {
  const config = deepFreeze(structuredClone(configuration));
  const { profile, requested_scope, connector } = config;

  return async function resolveWorkRegistrySourceAdmissionV1(input: RequestV1) {
    try {
      const request = deepFreeze(structuredClone(input));
      const { evaluation, workload, acquisition_context_ref } = request;
      const { scope, evidence_as_of, evaluated_at } = evaluation;
      const representation = await createGovernedOperationalRepresentationV2(config.representation);
      const tenant = representation.tenant_id, company = representation.company_id;
      if (dependencies.sources.mode !== "SYNTHETIC_OFFLINE_ONLY" ||
          evaluation.version !== 1 || scope.scope_type !== "REQUEST_DATASET" ||
          scope.request_id !== request.participation.correlation_id || scope.company_id !== company ||
          scope.domain !== requested_scope.domain || representation.domain_ref !== `domain:${scope.domain}` ||
          representation.governed_scope_ref !== perimeter || profile.profile_digest !== representation.profile_digest ||
          requested_scope.scopes.length !== 1 || requested_scope.scopes[0] !== stream ||
          requested_scope.intents.length !== 1 || requested_scope.intents[0] !== "INFORM" ||
          !isRef(acquisition_context_ref) || !isInstant(evidence_as_of) ||
          !isInstant(evaluated_at) || evidence_as_of > evaluated_at) return null;
      await verifyOperationalSignalEvaluationScopeV1(scope, { request_id: request.participation.correlation_id, company_id: company });

      const participation = await dependencies.participation.resolve(request.participation);
      const now = dependencies.now();
      if (!isInstant(now) || evaluated_at > now) return null;
      if (participation.session_id !== request.participation.session_id ||
          participation.correlation_id !== scope.request_id || participation.selected_company_id !== company ||
          participation.owning_tenant_id !== tenant) return null;

      let admission: AdmissionV1 | undefined;
      const authorization = await resolveDocumentaryAuthorityBindingV1(dependencies.db, participation, {
        as_of: now, correlation_id: scope.request_id, requested_scope,
      }, {
        mode: "SYNTHETIC_OFFLINE_ONLY",
        find: async () => {
          const records = await dependencies.sources.find(Object.freeze({
            tenant_id: tenant, company_id: company, governed_scope_ref: perimeter,
            source_identity_ref: representation.source_identity_ref, source_snapshot_ref: scope.source_snapshot_ref,
            request_id: scope.request_id,
          }));
          if (records.length !== 1 || !records[0]) return [];
          const selected = deepFreeze(structuredClone(records[0]));
          if (selected.lifecycle !== "ACTIVE" || !isInstant(selected.valid_from) || !isInstant(selected.valid_until) ||
              selected.valid_from > now || selected.valid_until <= now || typeof selected.historical_only !== "boolean" ||
              !isRef(selected.revision_ref) || !isPositiveInteger(selected.task_sheet_id) || selected.tenant_id !== tenant || selected.company_id !== company ||
              selected.governed_scope_ref !== perimeter || selected.source_identity_ref !== representation.source_identity_ref ||
              selected.representation_id !== representation.representation_id || selected.profile_digest !== profile.profile_digest ||
              selected.source_snapshot_ref !== scope.source_snapshot_ref) return [];
          admission = selected;
          return [{ ...selected, requested_scope, evaluation_scope: evaluation }];
        },
      });
      if (!authorization || !admission || authorization.source_identity_ref !== admission.source_identity_ref) return null;
      const retained = admission.retention.entries.find(entry => entry.documentary_ref === authorization.documentary_ref);
      if (!retained) return null;

      if (!isConnectorIdentityCoherent(connector.connectorId, connector) ||
          connector.identityId !== representation.source_binding_ref ||
          workload.tenantId !== tenant || workload.workloadId !== config.workload_id) return null;
      const authenticated = await dependencies.access.authenticateWorkload(workload);
      if (!authenticated || authenticated.workloadId !== workload.workloadId || authenticated.tenantId !== tenant ||
          !isRef(authenticated.authenticationId) ||
          await dependencies.access.authorizeConnectorUse({
            workload: authenticated, connectorIdentity: connector, capability: READ_EDGE_OBSERVATIONS,
          }) !== true) return null;
      const credential = await dependencies.access.resolveConnectorCredential(connector.credentialReference);
      if (!credential || credential.credentialReference !== connector.credentialReference ||
          typeof credential.secret !== "string" || !credential.secret.length) return null;

      const reference = Object.freeze({
        source_snapshot_ref: admission.source_snapshot_ref, source_identity_ref: admission.source_identity_ref,
        revision_ref: admission.revision_ref,
      });
      const original = await dependencies.sources.read(reference);
      if (!(original instanceof Uint8Array)) return null;
      const rows = await verifySnapshot(Uint8Array.from(original), admission, config, retained.documentary_acquired_at);

      // The existing bridge treats observation and effective time as equal.
      const sourceTime = retained.source_observation_time;
      const eligible = !admission.historical_only && sourceTime.kind === "INSTANT" &&
        rows.every(row => row.observed_at && row.observed_at <= sourceTime.at &&
          row.effective_from && row.effective_from <= evidence_as_of &&
          row.effective_until && now < row.effective_until);
      const binding = eligible ? await resolvePersistentRepresentationScopeV2(representation, tenant, evaluation, {
        acquisition_context_ref, workload_id: authenticated.workloadId,
      }, async query => ({
        ...query, representation, profile, subject_kind: subjectKind, evidence_kind: config.evidence_kind,
        dimension_ref: config.dimension_ref, operational_state_ref: config.operational_state_ref,
        allowed_state_refs: config.allowed_state_refs, admission_ref: authorization.admission_ref,
        capability_id: "read_edge_observations",
      })) : null;

      return deepFreeze({
        ...reference, outcome: binding ? "STATE_BINDING_VERIFIED" as const : "DOCUMENTARY_ONLY" as const,
        mode: "SYNTHETIC_OFFLINE_ONLY" as const, binding, rows,
        tenant_id: tenant, company_id: company, governed_scope_ref: perimeter, profile_digest: profile.profile_digest,
        representation_id: representation.representation_id, request_id: scope.request_id,
        scope_digest: scope.scope_digest, evidence_as_of, evaluated_at,
        documentary_acquired_at: retained.documentary_acquired_at, source_observation_time: sourceTime,
        admission_ref: authorization.admission_ref, authority_proof_ref: authorization.authority_proof_ref,
        workload_authentication_ref: authenticated.authenticationId, documentary_ref: authorization.documentary_ref,
        retention_id: authorization.retention_id, source_document_digest: authorization.expected_sha256,
        provenance_refs: authorization.provenance_refs,
        observational_only: true as const, grants_authority: false as const, grants_execution: false as const,
      });
    } catch {
      return null;
    }
  };
}
