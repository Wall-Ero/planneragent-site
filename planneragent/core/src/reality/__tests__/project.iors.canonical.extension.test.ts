import { beforeAll, describe, expect, it, vi } from "vitest";
import { bindOperationalSignalsToScopeV1, createOperationalSignalEvaluationScopeV1 } from "../../cockpit/operational.signal.evaluation.scope.v1";
import { createOperationalDomainEvidenceProfileV1, createOperationalSubjectRefV1 } from "../../cognition/canonical.operational.roles.v1";
import { createOperationalEdgeConnector, OPERATIONAL_EDGE_PROFILE, OPERATIONAL_EDGE_REPRESENTATION } from "../../connectors/generic.operational-edge.adapter";
import type { ConnectorAccessServices } from "../../industrial/connector.access";
import { registerConnector } from "../../industrial/system.registry";
import { composeCanonicalOperationalRealityV1, retrieveCanonicalStructuredRealityV1 } from "../canonical.operational.reality.composition.v1";
import { executeGovernedAcquisitionEvaluationBatchV1 } from "../governed.acquisition.evaluation.batch.v1";
import { bridgeGovernedPersistentStateAcquisitionV2 } from "../persistent.source.observation.bridge.v1";
import { alignGovernedMultiSourceOperationalRealityV1 } from "../governed.multi-source.reality.alignment.v1";
import { createGovernedOperationalRepresentationV2, createObservationBreadthV1, resolvePersistentRepresentationScopeV2 } from "../governed.operational.representation.v1";

const tenant = "tenant:fixture", company = "company:fixture", source = "WORK-REGISTRY-FIXTURE";
const connector = "connector-identity:operational-edge-production-rest", perimeter = "project:DEV-02";
const t1 = "2026-11-29T10:00:00.000Z", t2 = "2026-11-29T11:00:00.000Z";
let now = t1;
let rows: unknown[] = [];
const fetchFixture = vi.fn<typeof fetch>(async (_url, init) => {
  if (init?.method === "HEAD") return new Response(null, { status: 204 });
  return Response.json({ schema_version: OPERATIONAL_EDGE_REPRESENTATION, source_system: source, observations: rows });
});
const access: ConnectorAccessServices = {
  async authenticateWorkload(evidence) { return { ...evidence, authenticationId: "authorization:fixture" }; },
  async authorizeConnectorUse() { return true; },
  async resolveConnectorCredential(credentialReference) { return { credentialReference, secret: "synthetic-fixture" }; },
};
beforeAll(() => {
  registerConnector(createOperationalEdgeConnector({
    profile: OPERATIONAL_EDGE_PROFILE, profileVersion: "1", baseUrl: "https://work-registry.invalid",
    observationsPath: "/observations", tenantId: tenant, companyId: company, ownerId: "owner:fixture",
    sourceSystem: source, sourceRegion: "EU", credentialReference: "secret://test/offline",
    authenticationProfile: "BEARER_TOKEN_V1", requestTimeoutMs: 1000,
  }, { fetch: fetchFixture, now: () => Date.parse(now) }));
});

async function setup(n = 1) {
  now = n === 1 ? t1 : t2;
  fetchFixture.mockClear();
  const profile = await createOperationalDomainEvidenceProfileV1({
    version: 1, profile_ref: "profile:project", domain_ref: "domain:project", profile_version: "1",
    supported_subject_kinds: ["PROJECT_ACTIVITY"], relationship_family_ref: "relationships:project",
    evidence_mappings: [{ evidence_kind: "ACTIVITY_STATUS", role: "OBSERVATION", modality: "SNAPSHOT" }],
  });
  const representation = await createGovernedOperationalRepresentationV2({
    version: 2, representation_ref: "representation:dev-02", tenant_id: tenant, company_id: company,
    domain_ref: profile.domain_ref, governed_scope_ref: perimeter, source_binding_ref: connector,
    source_identity_ref: source, profile_digest: profile.profile_digest, refresh_policy_ref: "refresh:fixture",
    provenance_refs: [`representation-provenance:${n}`], causal_lineage_refs: ["lineage:fixture"],
  });
  const request_id = `request:${n}`, source_snapshot_ref = `snapshot:${n}`, evidence_selection_ref = `selection:${n}`;
  const scope = await createOperationalSignalEvaluationScopeV1({
    version: 1, scope_type: "REQUEST_DATASET", request_id, company_id: company, domain: "project",
    evidence_selection_ref, source_snapshot_ref,
  });
  const evaluation_scope = await bindOperationalSignalsToScopeV1({
    scope, request_id, company_id: company, evidence_as_of: now, evaluated_at: now,
  });
  const contextId = `acquisition:${n}`;
  const execution = {
    capability_id: "read_edge_observations", payload: {},
    workload_identity: { workloadId: "worker:fixture", tenantId: tenant, authenticationEvidence: "fixture" },
    data_access_context: {
      contextId, tenantId: tenant, targetTenantId: tenant, sourceSystem: source, sourceRegion: "EU", targetRegion: "EU",
      runtimeLocality: "TENANT_LOCAL", encryptionDomain: "EXECUTION_MEMORY",
      transportEvidence: { contextId, connectorIdentityId: connector, scheme: "HTTPS", secure: true },
      encryptionEvidence: { contextId, connectorIdentityId: connector, domain: "EXECUTION_MEMORY", encryptedAtRest: true, encryptedInTransit: true },
    },
  } as const;
  const entry = { version: 1, acquisition_id: contextId, execution, representation, fact_bindings: [] } as const;
  const input = {
    version: 1, tenant_id: tenant, company_id: company, request_id, source_snapshot_ref, evidence_selection_ref,
    evaluation_scope, evidence_as_of: now, acquisitions: [entry], temporal_bindings: [], representation_relationships: [], coverage: [],
  } as const;
  const grant = {
    representation, profile, request_id, scope_id: scope.scope_id, scope_digest: scope.scope_digest, source_snapshot_ref,
    evidence_as_of: now, evaluated_at: now, acquisition_context_ref: contextId, workload_id: "worker:fixture",
    subject_kind: "PROJECT_ACTIVITY", evidence_kind: "ACTIVITY_STATUS", dimension_ref: "dimension:activity-status",
    operational_state_ref: "state-dimension:reported", allowed_state_refs: ["state:READY", "state:DONE"],
    admission_ref: "admission:fixture", capability_id: "read_edge_observations",
  } as const;
  const makeRow = (id: string, state_ref: string) => ({
    observation_id: `observation:${n}:${id}`, source_asset_id: `${perimeter}/${id}`, observed_at: now,
    payload: { governed_scope_ref: perimeter, source_snapshot_ref, state_ref },
  });
  rows = n === 1 ? [makeRow("A", "state:READY")] : [makeRow("A", "state:DONE"), makeRow("B", "state:READY")];
  const resolve = vi.fn(async () => grant);
  const deps = { access_services: access, adapter_options: { now: () => Date.parse(now) }, persistent_scope_resolver: resolve };
  return { input, entry, deps, grant };
}

describe("governed project I-ORS", () => {
  it("retains one identity as real offline acquisitions change the request, snapshot, subjects and state", async () => {
    const first = await setup();
    const a = await executeGovernedAcquisitionEvaluationBatchV1(first.input, first.deps);
    expect(fetchFixture.mock.calls.map(([, init]) => init?.method)).toEqual(["HEAD", "GET"]);
    const second = await setup(2);
    const b = await executeGovernedAcquisitionEvaluationBatchV1(second.input, second.deps);
    expect(fetchFixture.mock.calls.map(([, init]) => init?.method)).toEqual(["HEAD", "GET"]);
    expect(first.entry.representation.representation_id).toBe(second.entry.representation.representation_id);
    expect(first.entry.representation.artifact_digest).not.toBe(second.entry.representation.artifact_digest);
    expect(a.request_id).not.toBe(b.request_id);
    expect(a.source_snapshot_ref).not.toBe(b.source_snapshot_ref);
    expect(a.scope_digest).not.toBe(b.scope_digest);
    expect(a.observation_breadth.count).toBe(1);
    expect(b.observation_breadth.representations).toEqual(a.observation_breadth.representations);
    expect(b.observation_breadth.count).toBe(1);
    expect(a.canonical_reality.canonical_subject_refs).toHaveLength(1);
    expect(b.canonical_reality.canonical_subject_refs).toHaveLength(2);
    expect(b.canonical_reality.canonical_subject_refs).toContain(a.canonical_reality.canonical_subject_refs[0]);
    const pa = a.canonical_reality.structured_evidence[0]!.structured_observation!;
    const pb = b.canonical_reality.structured_evidence.map(e => e.structured_observation!).find(o => o.local_subject_ref === pa.local_subject_ref)!;
    const reference = await retrieveCanonicalStructuredRealityV1(b.canonical_reality, pb.observation_ref);
    expect(pa.claim).toEqual({ kind: "STATE", value_ref: "state:READY" });
    expect(reference.audit_observations[0]?.claim).toEqual({ kind: "STATE", value_ref: "state:DONE" });
    expect(pb.observed_at).toBe(t2);
    expect(pb.provenance_refs).toEqual(expect.arrayContaining(["acquisition:2", "authorization:fixture", "snapshot:2"]));
    expect(b).toMatchObject({ grants_authority: false, grants_execution: false, executable: false });
    expect(b.canonical_reality).toMatchObject({ grants_authority: false, grants_execution: false });
  });

  it("denies workload authorization and missing trusted admission before connector invocation", async () => {
    const f = await setup();
    await expect(executeGovernedAcquisitionEvaluationBatchV1(f.input, {
      ...f.deps, access_services: { ...access, authorizeConnectorUse: async () => false },
    })).rejects.toThrow("GOVERNED_ACQUISITION_ADAPTER_FAILED");
    await expect(executeGovernedAcquisitionEvaluationBatchV1(f.input, {
      ...f.deps, persistent_scope_resolver: async () => null,
    })).rejects.toThrow("IORS_PERSISTENT_SCOPE");
    expect(fetchFixture).not.toHaveBeenCalled();
  });

  it.each(["ENTITY", "PATH"] as const)(
    "denies %s before admission lookup or connector invocation", async scope_type => {
      const f = await setup();
      const subject = await createOperationalSubjectRefV1({
        version: 1, tenant_id: tenant, company_id: company, profile: f.grant.profile,
        subject_kind: "PROJECT_ACTIVITY", subject_ref: `${perimeter}/A`,
      });
      const { request_id, source_snapshot_ref, evidence_selection_ref, evidence_as_of } = f.input;
      const scope = await createOperationalSignalEvaluationScopeV1({
        version: 1, scope_type, request_id, company_id: company, domain: "project",
        source_snapshot_ref, evidence_selection_ref,
        ...(scope_type === "ENTITY" ? { operational_subject: subject } :
          { path: { subgraph_ref: "graph:dev-02", seed_refs: [subject.subject_id] } }),
      });
      const evaluation_scope = await bindOperationalSignalsToScopeV1({
        scope, request_id, company_id: company, evidence_as_of, evaluated_at: evidence_as_of,
      });

      await expect(executeGovernedAcquisitionEvaluationBatchV1({ ...f.input, evaluation_scope }, f.deps))
        .rejects.toThrow("IORS_PERSISTENT_SCOPE_TYPE_UNSUPPORTED");
      expect(f.deps.persistent_scope_resolver).not.toHaveBeenCalled();
      expect(fetchFixture).not.toHaveBeenCalled();
    },
  );

  it.each(["tenant_id", "company_id", "domain_ref", "source_binding_ref", "source_identity_ref", "governed_scope_ref"] as const)(
    "denies substitution of %s before connector invocation", async field => {
      const f = await setup();
      const representation = { ...f.entry.representation, [field]: "different:fixture" };
      await expect(executeGovernedAcquisitionEvaluationBatchV1({
        ...f.input, acquisitions: [{ ...f.entry, representation }],
      }, f.deps)).rejects.toThrow("IORS_PERSISTENT_SCOPE");
      expect(fetchFixture).not.toHaveBeenCalled();
    },
  );

  it("denies changed source context, stale scope admission and wrong state snapshot", async () => {
    const f = await setup();
    const misbound = { ...f.entry, execution: { ...f.entry.execution, data_access_context: {
      ...f.entry.execution.data_access_context, sourceSystem: "substituted",
    } } };
    await expect(executeGovernedAcquisitionEvaluationBatchV1({ ...f.input, acquisitions: [misbound] }, f.deps)).rejects.toThrow("IORS_PERSISTENT_SCOPE");
    await expect(executeGovernedAcquisitionEvaluationBatchV1(f.input, {
      ...f.deps, persistent_scope_resolver: async () => ({ ...f.grant, scope_digest: "bad" }),
    })).rejects.toThrow("IORS_PERSISTENT_SCOPE");
    expect(fetchFixture).not.toHaveBeenCalled();
    const row = rows[0] as { payload: Record<string, unknown> };
    row.payload.source_snapshot_ref = "snapshot:wrong";
    await expect(executeGovernedAcquisitionEvaluationBatchV1(f.input, f.deps)).rejects.toThrow("PERSISTENT_STATE_OBSERVATION_INVALID");
  });

  it("rejects bypasses at breadth, alignment and direct composition", async () => {
    const f = await setup();
    const result = await executeGovernedAcquisitionEvaluationBatchV1(f.input, f.deps);
    const execution = result.adapter_results[0]!;
    if (!execution.ok) throw new Error("expected admitted adapter result");
    const binding = await resolvePersistentRepresentationScopeV2(f.entry.representation, tenant, f.input.evaluation_scope, {
      acquisition_context_ref: f.grant.acquisition_context_ref, workload_id: f.grant.workload_id,
    }, f.deps.persistent_scope_resolver);
    await expect(bridgeGovernedPersistentStateAcquisitionV2(structuredClone(execution), binding, f.input.evaluation_scope))
      .rejects.toThrow("PERSISTENT_STATE_ACQUISITION_MISMATCH");
    await expect(bridgeGovernedPersistentStateAcquisitionV2(execution, binding, f.input.evaluation_scope))
      .rejects.toThrow("PERSISTENT_STATE_ACQUISITION_MISMATCH");
    const evidence = result.alignment.canonical_evidence[0]!;
    const observation = evidence.structured_observation!;
    await expect(createObservationBreadthV1({
      version: 1, evaluation_scope: f.input.evaluation_scope, representations: [f.entry.representation],
    })).rejects.toThrow("IORS_PERSISTENT_SCOPE");
    await expect(alignGovernedMultiSourceOperationalRealityV1({
      version: 1, tenant_id: tenant, evaluation_scope: f.input.evaluation_scope,
      observations: [structuredClone(observation)], temporal_bindings: [], representation_relationships: [],
    })).rejects.toThrow("PERSISTENT_STATE_OBSERVATION_UNADMITTED");
    const compose = (item: typeof evidence) => composeCanonicalOperationalRealityV1({
      version: 1, tenant_id: tenant, evaluation_scope: f.input.evaluation_scope, coverage: [], evidence: [item],
    });
    await expect(compose(structuredClone(evidence))).rejects.toThrow("PERSISTENT_STATE_EVIDENCE_UNADMITTED");
    await expect(compose({ ...evidence, structured_observation: undefined, structured_observation_digest: undefined }))
      .rejects.toThrow("PERSISTENT_STATE_EVIDENCE_UNADMITTED");
  });
});
