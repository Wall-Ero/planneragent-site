import { beforeAll, describe, expect, it, vi } from "vitest";
import { bindOperationalSignalsToScopeV1, createOperationalSignalEvaluationScopeV1 } from "../../cockpit/operational.signal.evaluation.scope.v1";
import { createOperationalDomainEvidenceProfileV1, createOperationalSubjectRefV1 } from "../../cognition/canonical.operational.roles.v1";
import { createOperationalEdgeConnector, OPERATIONAL_EDGE_PROFILE, OPERATIONAL_EDGE_REPRESENTATION } from "../../connectors/generic.operational-edge.adapter";
import type { ConnectorAccessServices } from "../../industrial/connector.access";
import { registerConnector } from "../../industrial/system.registry";
import { composeCanonicalOperationalRealityV1, retrieveCanonicalStructuredRealityV1 } from "../canonical.operational.reality.composition.v1";
import { executeAdapter } from "../../industrial/adapter.runtime";
import { executeGovernedAcquisitionEvaluationBatchV1 } from "../governed.acquisition.evaluation.batch.v1";
import * as persistentObservationBridge from "../persistent.source.observation.bridge.v1";
import * as persistentRepresentation from "../governed.operational.representation.v1";
import { bridgeGovernedPersistentStateAcquisitionV2 } from "../persistent.source.observation.bridge.v1";
import { alignGovernedMultiSourceOperationalRealityV1 } from "../governed.multi-source.reality.alignment.v1";
import { createGovernedOperationalRepresentationV2, createObservationBreadthV1, finalizePersistentReadAdmissionV2, resolvePersistentReadAdmissionV2, resolvePersistentRepresentationScopeV2, samplePersistentEvaluationV2 } from "../governed.operational.representation.v1";

const tenant = "tenant:fixture", company = "company:fixture", source = "WORK-REGISTRY-FIXTURE";
const connector = "connector-identity:operational-edge-production-rest", perimeter = "project:DEV-02";
const t1 = "2026-11-29T10:00:00.000Z", t2 = "2026-11-29T11:00:00.000Z";
let now = t1;
let rows: { observation_id: string; source_asset_id: string; observed_at: string; payload: Record<string, unknown> }[] = [];
let revision: string, snapshot: string;
let wire: string | undefined;
let onFetch: (method: string) => void;
const encode = () => JSON.stringify({ schema_version: OPERATIONAL_EDGE_REPRESENTATION, source_system: source,
  revision_ref: revision, source_snapshot_ref: snapshot, observations: rows });
async function digest(text: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
    byte => byte.toString(16).padStart(2, "0")).join("");
}
const advance = (ms: number) => { now = new Date(Date.parse(now) + ms).toISOString(); };
const fetchFixture = vi.fn<typeof fetch>(async (_url, init) => {
  onFetch(init?.method ?? "");
  if (init?.method === "HEAD") return new Response(null, { status: 204 });
  return new Response(wire ?? encode(), { headers: { "content-type": "application/json" } });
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
  wire = undefined;
  onFetch = () => {};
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
  revision = `revision:${n}`;
  snapshot = source_snapshot_ref;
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
    admission_ref: evidence_selection_ref, capability_id: "read_edge_observations",
  } as const;
  const makeRow = (id: string, state_ref: string) => ({
    observation_id: `observation:${n}:${id}`, source_asset_id: `${perimeter}/${id}`, observed_at: now,
    payload: { governed_scope_ref: perimeter, source_snapshot_ref, state_ref,
      effective_from: new Date(Date.parse(now) - 1000).toISOString(), effective_until: new Date(Date.parse(now) + 10000).toISOString(),
      source_row_ref: `row:${n}:${id}` },
  });
  rows = n === 1 ? [makeRow("A", "state:READY")] : [makeRow("A", "state:DONE"), makeRow("B", "state:READY")];
  const revalidate = vi.fn(async () => true);
  const admission = {
    grant, snapshot: { revision_ref: revision, source_snapshot_ref, expected_sha256: await digest(encode()) },
    authority_proof_ref: "proof:fixture", historical_only: false, revalidate,
  };
  const resolve = vi.fn(async () => admission);
  const deps = { access_services: access, adapter_options: { now: () => Date.parse(now) }, persistent_scope_resolver: resolve };
  return { input, entry, deps, grant, admission, revalidate };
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
      ...f.deps, persistent_scope_resolver: async () => ({ ...f.admission, grant: { ...f.grant, scope_digest: "bad" } }),
    })).rejects.toThrow("IORS_PERSISTENT_SCOPE");
    expect(fetchFixture).not.toHaveBeenCalled();
    const row = rows[0] as { payload: Record<string, unknown> };
    row.payload.source_snapshot_ref = "snapshot:wrong";
    await expect(executeGovernedAcquisitionEvaluationBatchV1(f.input, f.deps)).rejects.toThrow("GOVERNED_ACQUISITION_ADAPTER_FAILED");
  });

  it("rejects bypasses at breadth, alignment and direct composition", async () => {
    const f = await setup();
    const result = await executeGovernedAcquisitionEvaluationBatchV1(f.input, f.deps);
    const execution = result.adapter_results[0]!;
    if (!execution.ok) throw new Error("expected admitted adapter result");
    const binding = await resolvePersistentRepresentationScopeV2(f.entry.representation, tenant, f.input.evaluation_scope, {
      acquisition_context_ref: f.grant.acquisition_context_ref, workload_id: f.grant.workload_id,
    }, async () => f.grant);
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

it("denies a mixed V1/V2 batch before admission or external I/O", async () => {
  const f = await setup();
  const mixed = { ...f.entry, acquisition_id: "other", representation: { ...f.entry.representation, version: 1 as const, governed_scope_refs: [], subject_refs: [], source_binding_refs: [] } };
  await expect(executeGovernedAcquisitionEvaluationBatchV1({ ...f.input, acquisitions: [f.entry, mixed] }, f.deps))
    .rejects.toThrow("GOVERNED_ACQUISITION_MIXED_VERSIONS");
  expect(f.deps.persistent_scope_resolver).not.toHaveBeenCalled();
  expect(fetchFixture).not.toHaveBeenCalled();
});

it("uses one advancing evaluation for two acquisitions and preserves separate effectivity", async () => {
  const f = await setup();
  const contextId = "acquisition:second";
  const data = f.entry.execution.data_access_context;
  const acquisition = { ...f.entry, acquisition_id: contextId, execution: {
    ...f.entry.execution, data_access_context: { ...data, contextId,
      transportEvidence: { ...data.transportEvidence, contextId }, encryptionEvidence: { ...data.encryptionEvidence, contextId },
    },
  } };
  onFetch = () => advance(75);
  const result = await executeGovernedAcquisitionEvaluationBatchV1({ ...f.input, acquisitions: [f.entry, acquisition] }, {
    ...f.deps, adapter_options: { now: () => { advance(1); return Date.parse(now); } },
    persistent_scope_resolver: async query => ({ ...f.admission, grant: { ...f.grant, acquisition_context_ref: query.acquisition_context_ref } }),
  });
  const [first, second] = result.adapter_execution_evidence;
  expect(first.acquired_at! < second.acquired_at!).toBe(true);
  expect(first.evaluated_at).toBe(second.evaluated_at);
  expect(second.evaluated_at! > second.acquired_at!).toBe(true);
  expect(first.evaluated_at! > f.input.evaluation_scope.evaluated_at).toBe(true);
  expect(result.evidence_as_of).toBe(t1);
  const observed = result.canonical_reality.structured_evidence[0]!.structured_observation!;
  expect(observed.observed_at).toBe(t1);
  expect(observed.effective_from).toBe("2026-11-29T09:59:59.000Z");
  expect(observed.effective_until).toBe("2026-11-29T10:00:10.000Z");
});

it.each(["before-HEAD", "after-HEAD", "after-GET", "finalization"] as const)("denies revocation %s", async phase => {
  const f = await setup();
  let allowed = phase !== "before-HEAD";
  f.revalidate.mockImplementation(async () => allowed);
  let io = 0;
  onFetch = method => {
    io++;
    if ((phase === "after-HEAD" && method === "HEAD") || (phase === "after-GET" && method === "GET")) allowed = false;
  };
  if (phase === "finalization") {
    let checksAfterGet = 0;
    f.revalidate.mockImplementation(async () => io < 2 || ++checksAfterGet <= 2);
  }
  await expect(executeGovernedAcquisitionEvaluationBatchV1(f.input, f.deps)).rejects.toThrow();
  expect(io).toBe(phase === "before-HEAD" ? 0 : phase === "after-HEAD" ? 1 : 2);
});

it.each(["revision", "row", "expired", "future", "unknown", "no_effectivity"] as const)("denies %s", async changed => {
  const f = await setup();
  if (changed === "revision") revision = "revision:substituted";
  if (changed === "row") rows[0].payload.source_snapshot_ref = "snapshot:substituted";
  if (changed === "expired") rows[0].payload.effective_until = t1;
  if (changed === "future") rows[0].observed_at = "2026-11-29T10:00:01.000Z";
  if (changed === "unknown") rows[0].observed_at = "UNKNOWN";
  if (changed === "no_effectivity") delete rows[0].payload.effective_from;
  const expected_sha256 = await digest(encode());
  await expect(executeGovernedAcquisitionEvaluationBatchV1(f.input, {
    ...f.deps, persistent_scope_resolver: async () => ({ ...f.admission, snapshot: { ...f.admission.snapshot, expected_sha256 } }),
  })).rejects.toThrow();
});

it("denies an equal parsed JSON served as different bytes", async () => {
  const f = await setup();
  wire = encode() + "\n";
  await expect(executeGovernedAcquisitionEvaluationBatchV1(f.input, f.deps)).rejects.toThrow("GOVERNED_ACQUISITION_ADAPTER_FAILED");
});

it("rejects duplicate acquisition context before any I/O", async () => {
  const f = await setup();
  await expect(executeGovernedAcquisitionEvaluationBatchV1({
    ...f.input, acquisitions: [f.entry, { ...f.entry, acquisition_id: "replay" }],
  }, f.deps)).rejects.toThrow("GOVERNED_ACQUISITION_CONTEXT_REPLAY");
  expect(fetchFixture).not.toHaveBeenCalled();
});

it("consumes a genuine receipt once even when its evaluation binding is rebuilt", async () => {
  const f = await setup();
  const admission = await resolvePersistentReadAdmissionV2(f.entry.representation, tenant, f.input.evaluation_scope, {
    acquisition_context_ref: f.grant.acquisition_context_ref, workload_id: f.grant.workload_id,
  }, f.deps.persistent_scope_resolver);
  await expect(finalizePersistentReadAdmissionV2(admission, f.input.evaluation_scope))
    .rejects.toThrow("IORS_PERSISTENT_SCOPE_TIME_UNATTESTED");
  const result = await executeAdapter(f.entry.execution, access, {
    ...f.deps.adapter_options, governedEdgeRead: { admission, now: () => Date.parse(now) },
  });
  if (!result.ok) throw new Error("fixture should produce a genuine receipt");
  const evaluation = await samplePersistentEvaluationV2({
    scope: f.input.evaluation_scope.scope, evidence_as_of: f.input.evidence_as_of,
    request_id: f.input.request_id, company_id: f.input.company_id,
  }, () => Date.parse(now));
  const binding = await finalizePersistentReadAdmissionV2(admission, evaluation);
  const forged = { ...result, connector_revision: result.connector_revision + 1 };
  await expect(bridgeGovernedPersistentStateAcquisitionV2(forged, binding, evaluation))
    .rejects.toThrow("PERSISTENT_STATE_ACQUISITION_MISMATCH");
  await expect(bridgeGovernedPersistentStateAcquisitionV2(result, binding, evaluation))
    .resolves.toHaveLength(1);
  const rebuilt = await finalizePersistentReadAdmissionV2(admission, evaluation);
  await expect(bridgeGovernedPersistentStateAcquisitionV2(result, rebuilt, evaluation))
    .rejects.toThrow("PERSISTENT_STATE_ACQUISITION_MISMATCH");
});

it.each([
  { label: "a strictly increasing sequence", windows: [[0, 1000], [2000, 3000]] },
  { label: "a next start equal to the previous completion", windows: [[0, 1000], [1000, 3000]] },
  { label: "the documented rollback", windows: [[0, 3000], [1000, 2000]], deniedIndex: 1 },
  { label: "a late rollback", windows: [[0, 1000], [1500, 3000], [2000, 2500]], deniedIndex: 2 },
  { label: "completion before execution", windows: [[1000, 500]], deniedIndex: 0 },
  { label: "completion after evaluation", windows: [[0, 5000]], deniedIndex: 0 },
])("governs V2 receipt order for $label", async ({ windows, deniedIndex }) => {
  const f = await setup();
  const at = (ms: number) => new Date(Date.parse(t1) + ms).toISOString();
  const acquisitions = windows.map((_, index) => {
    const contextId = `clock:acquisition:${index}`;
    const context = f.entry.execution.data_access_context;
    return { ...f.entry, acquisition_id: contextId, execution: {
      ...f.entry.execution, data_access_context: { ...context, contextId,
        transportEvidence: { ...context.transportEvidence, contextId },
        encryptionEvidence: { ...context.encryptionEvidence, contextId },
      },
    } };
  });
  let reads = 0;
  let finalCompletionPending = false;
  onFetch = method => {
    if (method !== "GET") return;
    now = at(windows[reads++][1]);
    finalCompletionPending = reads === windows.length;
  };
  const finalize = vi.spyOn(persistentRepresentation, "finalizePersistentReadAdmissionV2");
  const bridge = vi.spyOn(persistentObservationBridge, "bridgeGovernedPersistentStateAcquisitionV2");
  try {
    const result = executeGovernedAcquisitionEvaluationBatchV1({ ...f.input, acquisitions }, {
      ...f.deps,
      adapter_options: { now: () => {
        const current = Date.parse(now);
        if (finalCompletionPending) {
          finalCompletionPending = false;
          now = at(4000);
        }
        return current;
      } },
      persistent_scope_resolver: async query => {
        now = at(windows[reads][0]);
        return { ...f.admission, grant: { ...f.grant, acquisition_context_ref: query.acquisition_context_ref } };
      },
    });
    if (deniedIndex !== undefined) {
      await expect(result).rejects.toMatchObject({
        message: "GOVERNED_ACQUISITION_CLOCK_REGRESSION",
        acquisition_id: acquisitions[deniedIndex].acquisition_id,
      });
      expect(finalize).not.toHaveBeenCalled();
      expect(bridge).not.toHaveBeenCalled();
    } else {
      const batch = await result;
      expect(batch.adapter_execution_evidence.map(entry => ({
        executed_at: entry.executed_at, acquired_at: entry.acquired_at, evaluated_at: entry.evaluated_at,
      }))).toEqual(windows.map(([start, end]) => ({
        executed_at: at(start), acquired_at: at(end), evaluated_at: at(4000),
      })));
      expect(batch.canonical_reality.structured_evidence.map(item => item.evidence_role))
        .toEqual(windows.map(() => "CURRENT_FACT"));
      expect(finalize).toHaveBeenCalledTimes(windows.length);
      expect(bridge).toHaveBeenCalledTimes(windows.length);
    }
    expect(fetchFixture.mock.calls.map(([, init]) => init?.method)).toEqual(windows.flatMap(() => ["HEAD", "GET"]));
  } finally {
    bridge.mockRestore();
    finalize.mockRestore();
  }
});
