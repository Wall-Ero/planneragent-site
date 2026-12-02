import { OPERATIONAL_EDGE_REPRESENTATION } from "../connectors/generic.operational-edge.adapter";
import { createHash } from "node:crypto";
import { verifyOperationalSignalEvaluationScopeV1, type OperationalSignalScopeBindingV1 } from "../cockpit/operational.signal.evaluation.scope.v1";
import { createOperationalSubjectRefV1 } from "../cognition/canonical.operational.roles.v1";
import { resolveDocumentaryAuthorityBindingV1, type SyntheticDocumentaryAdmissionV1 } from "../governance/organizational-authority/documentary.authority.binding.v1";
import { deepFreeze } from "../governance/organizational-representation/organizational.representation.policy.v1";
import { READ_EDGE_OBSERVATIONS } from "../industrial/capabilities";
import { isConnectorIdentityCoherent, type ConnectorAccessServices, type ConnectorIdentity, type WorkloadIdentityEvidence } from "../industrial/connector.access";
import type { OrganizationalResponsibilityScopeV1 } from "../operational-identity/contracts/track-b.v1";
import type { ParticipationResolutionRequestV1, ResolvedOperationalParticipationV1 } from "../operational-identity/participation/participation.contracts.v1";
import type { OrganizationalParticipationRuntime } from "../operational-identity/participation/participation.runtime.v1";
import {
  createGovernedOperationalRepresentationV2, resolvePersistentRepresentationScopeV2,
  type PersistentRepresentationGrantV2, type PersistentReadAdmissionV2, type PersistentReadResolverV2,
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
      (effective_from !== undefined && !isInstant(effective_from)) ||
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

type SnapshotContextV1 = SnapshotReferenceV1 & Readonly<{
  documentary_ref: string;
  expected_sha256: string;
  tenant_id: string;
  company_id: string;
  profile_digest: string;
  task_sheet_id: number;
}>;

// The digest is obtained from the independently retained admission before consuming these bytes.
function readSnapshotRows(bytes: Uint8Array, admission: SnapshotContextV1, allowedStates: readonly string[], acquiredAt: string) {
  if (createHash("sha256").update(bytes).digest("hex") !== admission.expected_sha256) {
    throw new Error("WORK_REGISTRY_DIGEST_MISMATCH");
  }
  const snapshot = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
  if (snapshot.version !== 1 || snapshot.source_identity_ref !== admission.source_identity_ref ||
      snapshot.revision_ref !== admission.revision_ref || snapshot.source_snapshot_ref !== admission.source_snapshot_ref ||
      snapshot.tenant_id !== admission.tenant_id || snapshot.company_id !== admission.company_id ||
      snapshot.governed_scope_ref !== perimeter || snapshot.profile_digest !== admission.profile_digest ||
      snapshot.stream_id !== stream || snapshot.acquired_at !== acquiredAt ||
      !Array.isArray(snapshot.rows) || snapshot.rows.length === 0) {
    throw new Error("WORK_REGISTRY_SNAPSHOT_MISMATCH");
  }

  const tasks = new Set<string>();
  const sourceRows = new Set<string>();
  const rows = snapshot.rows.map(value => {
    const raw = record(value);
    const task = parseTask(raw, allowedStates, acquiredAt);
    if (task.sheet_id !== admission.task_sheet_id) throw new Error("WORK_REGISTRY_TASK_SHEET_MISMATCH");
    const source_row_ref = `${admission.documentary_ref}/sha256:${admission.expected_sha256}/${task.sheet_id}/${task.row_number}`;
    if (tasks.has(task.task_id) || sourceRows.has(source_row_ref)) throw new Error("WORK_REGISTRY_DUPLICATE_TASK_OR_ROW");
    tasks.add(task.task_id);
    sourceRows.add(source_row_ref);
    return { task, raw, source_row_ref };
  });
  return { rows, complete: snapshot.activity_coverage_complete === true };
}

async function verifySnapshot(bytes: Uint8Array, admission: AdmissionV1, config: ConfigurationV1, acquiredAt: string) {
  const { rows } = readSnapshotRows(bytes, { ...admission, profile_digest: config.profile.profile_digest }, config.allowed_state_refs, acquiredAt);
  return Promise.all(rows.map(async ({ task, source_row_ref }) => {
    const subject = await createOperationalSubjectRefV1({
      version: 1, tenant_id: admission.tenant_id, company_id: admission.company_id, profile: config.profile,
      subject_kind: subjectKind, subject_ref: `${perimeter}/${task.task_id}`,
    });
    return { ...task, subject_id: subject.subject_id, source_row_ref };
  }));
}

function attestedList(value: unknown, key: "task_ids" | "items"): readonly unknown[] | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const list = value as Record<string, unknown>;
  return list.complete === true && Array.isArray(list[key]) ? list[key] : undefined;
}

function readEligibility(rows: ReturnType<typeof readSnapshotRows>["rows"], complete: boolean) {
  const none = (reason: "INCOMPLETE_EVIDENCE" | "NO_ELIGIBLE" | "AMBIGUOUS") =>
    ({ candidate_id: null, reason, evidence_refs: [] } as const);
  if (!complete) return none("INCOMPLETE_EVIDENCE");
  const byId = new Map(rows.map(row => [row.task.task_id, row]));
  const dependencies = new Map<string, readonly string[]>();
  const prerequisiteReferences = new Map<string, string[]>();
  const blocked = new Set<string>();
  for (const { raw, task } of rows) {
    const predecessors = attestedList(raw.predecessors, "task_ids");
    const prerequisites = attestedList(raw.prerequisites, "items");
    if (!predecessors?.every((id): id is string => isRef(id) && byId.has(id)) ||
        new Set(predecessors).size !== predecessors.length || !prerequisites) return none("INCOMPLETE_EVIDENCE");
    dependencies.set(task.task_id, predecessors);
    const seen = new Set<string>();
    const refs: string[] = [];
    for (const input of prerequisites) {
      if (!input || typeof input !== "object" || Array.isArray(input)) return none("INCOMPLETE_EVIDENCE");
      const { ref, status, evidence_ref } = record(input);
      if (!isRef(ref) || seen.has(ref) || !isRef(evidence_ref) ||
          (status !== "SATISFIED" && status !== "UNSATISFIED")) return none("INCOMPLETE_EVIDENCE");
      seen.add(ref);
      refs.push(evidence_ref);
      if (status === "UNSATISFIED") blocked.add(task.task_id);
    }
    prerequisiteReferences.set(task.task_id, refs);
  }
  // Consume the dependency graph without inferring an order for eligible tasks.
  const resolved = new Set<string>();
  while (resolved.size < rows.length) {
    const before = resolved.size;
    for (const [id, predecessors] of dependencies) {
      if (predecessors.every(predecessor => resolved.has(predecessor))) resolved.add(id);
    }
    if (before === resolved.size) return none("INCOMPLETE_EVIDENCE");
  }
  // A completed task whose own prerequisites contradict completion cannot support a successor.
  if (rows.some(({ task }) => task.state_ref === "state:DONE" && (blocked.has(task.task_id) ||
      dependencies.get(task.task_id)!.some(id => byId.get(id)!.task.state_ref !== "state:DONE")))) {
    return none("INCOMPLETE_EVIDENCE");
  }
  const eligible = rows.filter(({ task }) => task.state_ref === "state:READY" && !blocked.has(task.task_id) &&
    dependencies.get(task.task_id)!.every(id => byId.get(id)!.task.state_ref === "state:DONE" && !blocked.has(id)));
  if (!eligible.length) return none("NO_ELIGIBLE");
  if (eligible.length !== 1) return none("AMBIGUOUS");
  const { task, source_row_ref } = eligible[0]!;
  const evidence_refs = [...new Set([source_row_ref, ...prerequisiteReferences.get(task.task_id)!,
    ...dependencies.get(task.task_id)!.flatMap(id => [byId.get(id)!.source_row_ref, ...prerequisiteReferences.get(id)!])])];
  return { candidate_id: task.task_id, reason: "UNIQUE_ELIGIBLE", evidence_refs } as const;
}

export function readStagingWorkRegistryObservationV1(bytes: Uint8Array, context: SnapshotContextV1 & Readonly<{
  acquired_at: string; observed_at?: string; evidence_as_of: string; evaluated_at: string;
}>) {
  const { rows, complete } = readSnapshotRows(bytes, context, ["state:READY", "state:DONE"], context.acquired_at);
  const current = isInstant(context.observed_at) && context.observed_at <= context.acquired_at &&
    context.acquired_at <= context.evidence_as_of && context.evidence_as_of <= context.evaluated_at &&
    rows.every(({ task }) => task.observed_at && task.observed_at <= context.observed_at! &&
      task.effective_from && task.effective_from <= context.evidence_as_of &&
      task.effective_until && context.evaluated_at < task.effective_until);
  const text = rows.map(({ task }) => `${task.task_id}: ${task.state_ref}`).join("\n");
  const valid_until = rows.map(({ task }) => task.effective_until ?? "").sort()[0]!;
  return {
    text, valid_until, current, ...readEligibility(rows, complete),
    row_refs: rows.map(row => row.source_row_ref),
  };
}

export function createWorkRegistrySourceAdmissionResolverV1(configuration: ConfigurationV1, dependencies: DependenciesV1) {
  const config = deepFreeze(structuredClone(configuration));
  const { profile, requested_scope, connector } = config;

  async function open(input: RequestV1, expected?: Readonly<{
    participation: ResolvedOperationalParticipationV1; authorityProof: string;
  }>) {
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

    const prior = expected?.participation;
    if (prior && (participation.principal_id !== prior.principal_id ||
        participation.membership_id !== prior.membership_id ||
        participation.membership_state_version !== prior.membership_state_version ||
        participation.ownership_reference !== prior.ownership_reference ||
        participation.company_selection_reference !== prior.company_selection_reference)) return null;

    let admission: AdmissionV1 | undefined;
    const authorization = await resolveDocumentaryAuthorityBindingV1(dependencies.db, participation, {
      as_of: now, correlation_id: scope.request_id, requested_scope,
      expected_authority_proof_ref: expected?.authorityProof,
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

    return {
      representation, tenant, company, evaluation, scope, evidence_as_of, evaluated_at, workload,
      acquisition_context_ref, admission, authorization, retained, authenticated, participation,
      credentialReference: credential.credentialReference, credentialSecret: credential.secret,
    };
  }

  async function prepare(input: RequestV1) {
    const request = deepFreeze(structuredClone(input));
    const opened = await open(request);
    if (!opened) return null;
    const { admission, authorization, authenticated, participation } = opened;
    const revalidate = async () => {
      const current = await open(request, { participation, authorityProof: authorization.authority_proof_ref });
      return !!current &&
        current.authenticated.authenticationId === authenticated.authenticationId &&
        current.credentialReference === opened.credentialReference && current.credentialSecret === opened.credentialSecret &&
        current.admission.admission_ref === admission.admission_ref &&
        current.admission.documentary_ref === admission.documentary_ref &&
        current.admission.retention_id === admission.retention_id &&
        current.admission.revision_ref === admission.revision_ref &&
        current.admission.expected_sha256 === admission.expected_sha256 &&
        current.admission.historical_only === admission.historical_only &&
        current.admission.task_sheet_id === admission.task_sheet_id &&
        current.admission.valid_from === admission.valid_from &&
        current.admission.valid_until === admission.valid_until;
    };
    return { ...opened, revalidate };
  }

  async function resolveWorkRegistrySourceAdmissionV1(input: RequestV1) {
    try {
      const prepared = await prepare(input);
      if (!prepared) return null;
      const { representation, tenant, company, evaluation, scope, evidence_as_of, evaluated_at,
        acquisition_context_ref, admission, authorization, retained, authenticated, revalidate } = prepared;
      const reference = Object.freeze({
        source_snapshot_ref: admission.source_snapshot_ref, source_identity_ref: admission.source_identity_ref,
        revision_ref: admission.revision_ref,
      });
      if (!await revalidate()) return null;
      const original = await dependencies.sources.read(reference);
      if (!await revalidate()) return null;
      if (!(original instanceof Uint8Array)) return null;
      const rows = await verifySnapshot(Uint8Array.from(original), admission, config, retained.documentary_acquired_at);

      const sourceTime = retained.source_observation_time;
      const eligible = !admission.historical_only && sourceTime.kind === "INSTANT" &&
        rows.every(row => row.observed_at && row.observed_at <= sourceTime.at &&
          row.effective_from && row.effective_from <= evidence_as_of &&
          row.effective_until && dependencies.now() < row.effective_until);
      const binding = eligible ? await resolvePersistentRepresentationScopeV2(representation, tenant, evaluation, {
        acquisition_context_ref, workload_id: authenticated.workloadId,
      }, async query => ({
        ...query, representation, profile, subject_kind: subjectKind, evidence_kind: config.evidence_kind,
        dimension_ref: config.dimension_ref, operational_state_ref: config.operational_state_ref,
        allowed_state_refs: config.allowed_state_refs, admission_ref: authorization.admission_ref,
        capability_id: "read_edge_observations",
      })) : null;

      if (!await revalidate()) return null;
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
  }

  // The input carries the retained document's original evaluation. The batch supplies a new
  // evaluation only after it acquires the exact same admitted bytes through the Edge adapter.
  function forAcquisition(input: RequestV1): PersistentReadResolverV2 {
    const request = deepFreeze(structuredClone(input));
    return async query => {
      const prepared = await prepare(request);
      if (!prepared) return null;
      const { admission, authorization, retained, representation, scope, evidence_as_of,
        acquisition_context_ref, authenticated, revalidate } = prepared;
      if (admission.historical_only || retained.source_observation_time.kind !== "INSTANT" ||
          query.acquisition_context_ref !== acquisition_context_ref || query.workload_id !== authenticated.workloadId ||
          query.representation_id !== representation.representation_id || query.request_id !== scope.request_id ||
          query.scope_digest !== scope.scope_digest || query.source_snapshot_ref !== scope.source_snapshot_ref ||
          query.evidence_as_of !== evidence_as_of) return null;
      const observationTime = retained.source_observation_time.at;
      return {
        grant: {
          ...query, representation, profile, subject_kind: subjectKind, evidence_kind: config.evidence_kind,
          dimension_ref: config.dimension_ref, operational_state_ref: config.operational_state_ref,
          allowed_state_refs: config.allowed_state_refs, admission_ref: authorization.admission_ref,
          capability_id: "read_edge_observations",
        },
        snapshot: {
          revision_ref: admission.revision_ref, source_snapshot_ref: admission.source_snapshot_ref,
          expected_sha256: admission.expected_sha256,
        },
        authority_proof_ref: authorization.authority_proof_ref,
        historical_only: false,
        normalization_ref: "work-registry-source-admission:v1",
        revalidate,
        async decode(bytes) {
          const rows = await verifySnapshot(bytes, admission, config, retained.documentary_acquired_at);
          if (rows.some(row => !row.observed_at || row.observed_at > observationTime ||
              !row.effective_from || !row.effective_until)) throw new Error("WORK_REGISTRY_STATE_TIME_UNATTESTED");
          return {
            schema_version: OPERATIONAL_EDGE_REPRESENTATION, source_system: admission.source_identity_ref,
            revision_ref: admission.revision_ref, source_snapshot_ref: admission.source_snapshot_ref,
            observations: rows.map(row => ({
              observation_id: row.source_row_ref, source_asset_id: `${perimeter}/${row.task_id}`, observed_at: row.observed_at,
              payload: {
                governed_scope_ref: perimeter, source_snapshot_ref: admission.source_snapshot_ref, state_ref: row.state_ref,
                effective_from: row.effective_from, effective_until: row.effective_until, source_row_ref: row.source_row_ref,
              },
            })),
          };
        },
      } satisfies PersistentReadAdmissionV2;
    };
  }

  return Object.assign(resolveWorkRegistrySourceAdmissionV1, { forAcquisition });
}
